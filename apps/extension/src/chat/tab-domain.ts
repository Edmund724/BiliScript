import { prefersActiveReducedMotion, resolveNodeDocument } from "@biliscript/reader/shared/cross-doc";
import { isPanelResizing, syncScrollTopRecedeState } from "@biliscript/reader/ui/spring-motion";
import {
  animateNavFadeIn,
  NAV_EXIT_DURATION_MS,
  NAV_EXIT_EASING,
  supportsWebAnimations
} from "@biliscript/reader/ui/nav-motion";
import { isNativeSidePanelHost } from "../shared/runtime-capabilities.js";
import {
  findDanmakuPreviewAtTime,
  findSubtitlePreviewAtTime,
  type TimestampNavDeps
} from "@biliscript/reader/ui/timestamp-nav";
import { confirmDialog as defaultConfirmDialog, type ConfirmDialogOptions } from "@biliscript/reader/ui/confirm-dialog";
import type { CaptureCurrentVideoFrame, ImagePart } from "@biliscript/core/ai/types";
import { buildContextKey } from "@biliscript/core/ai/conversation";
import { getRenderableSubtitleItems } from "@biliscript/core/settings/reader-transcribing";
import type { TextAttachmentPart } from "@biliscript/core/shared/text-attachments";
import type { ChatMessageQuote } from "@biliscript/reader/chat/message-quote";
import type { SiteId } from "@biliscript/reader/shared/site";
import type { DanmakuResult, HotCommentsResult } from "@biliscript/core/shared/video-dto";
import type { NativeVideoContextPayload } from "@biliscript/core/ai/youtube-native-video";
import type {
  VideoPlayerControlCommand,
  VideoPlayerControlResult
} from "@biliscript/core/shared/video-player-control";
import type { ManageVideoNotesExecutionResult } from "../ai/manage-video-notes-tool.js";
import type { ChatNoteToolRequestEvent } from "./protocol.js";
import { createVideoNotesToolExecutor } from "../notes/video-notes-tool-executor.js";
import { resolveEffectiveNoteDownloadSubdir } from "../notes/export-actions.js";
import type { HostPermissionResult, ProviderOriginsProxyResult } from "../core/host-permissions.js";
import type { ClipState } from "@biliscript/reader/state/page-state";
import type { NoteExportTarget, Settings } from "@biliscript/core/settings/defaults";
import { normalizeNoteExportTarget } from "@biliscript/core/settings/validators";
import {
  createInProcessContextFetch,
  createInProcessPinnedContextResolver,
  ensureContextCommunitySignals,
  type ContextFetch
} from "../core/context-assembly.js";
import { resolveAiConversationContext, resolveAiConversationPageRef } from "../ai/context-resolver.js";
import {
  applyConversationIdentity,
  applyLiveContextToMain,
  chatSessionState,
  defaultProviderMissingKey,
  detachConversationIdentity
} from "@biliscript/reader/chat/chat-state";
import {
  createChatRuntime,
  type ChatRuntimePort,
  type ChatRuntimeUi,
  type ChatTurnKind,
  type CommittedChatTurnInfo,
  type SendTurnOptions,
  type SendVerdict
} from "./chat-runtime.js";
import type { SaveNoteActionResult } from "@biliscript/reader/chat/render/message-actions";
import type { SlashSkillMeta } from "@biliscript/reader/chat/conversation-types";
import type { BrowserControl } from "../browser/scope.js";
import type { ChatMcpSelection } from "./mcp-prefs.js";
import type { ExpandedSlashSkillTurn, SlashSkillDefinition } from "./slash-skills.js";
import type { StorageArea } from "@biliscript/core/shared/storage-area";
import {
  createConversationStore,
  type ConversationChange,
  type ConversationContextNotice,
  type ConversationDeletion,
  type LoadContextStateOptions,
  type StreamInterruptOptions
} from "./conversation-store.js";
import { createContextLoad, isPinnedContextStrict } from "./context-load.js";
import { createSendGate, type StartSubtitleFetchOptions } from "./send-gate.js";
import type { EnsureOnDemandAsrResult } from "../asr/asr-trigger.js";
import { createConversationReplay } from "@biliscript/reader/chat/replay";
import type { GeneralStreamViewController } from "@biliscript/reader/chat/general-stream-view";
import { deleteGeneralSegmentEntry } from "./conversation-storage.js";

export {
  chatSessionState,
  applyLiveContextToMain,
  detachConversationIdentity,
  rebuildCurrentContextKeyFromContext
} from "@biliscript/reader/chat/chat-state";
export { OFFSCREEN_CHAT_PORT_NAME } from "./protocol.js";
export {
  CONVERSATIONS_STORAGE_KEY,
  CONVERSATIONS_SYNC_SIGNAL_KEY,
  applyConversationSyncSignal,
  syncSavedConversationsFromStorage
} from "./conversation-store.js";
export { parseModelOptionValue } from "@biliscript/core/shared/selected-provider";
export { isPinnedContextStrict } from "./context-load.js";

export type { ChatTurnKind, CommittedChatTurnInfo };

export const NON_VIDEO_CONTEXT_MESSAGE = "有什么想聊的？";

export interface ScheduleLiveContextSyncOptions {
  forceRefresh?: boolean;
  preserveInput?: boolean;
}

export type ChatTabDomainUi = Omit<ChatRuntimeUi, "showSetupBlockedState">;

export interface ChatTabViewAdapter {
  hasSelectableModels: () => boolean;
  getSetupStateHtml: () => string;
  focusSetupAction?: () => void;
  getInputImageCount: () => number;
  clearInputImages: () => void;
  getInputAttachmentCount?: () => number;
  clearInputAttachments?: () => void;
  suggestions: {
    refresh: () => void;
    clear: () => void;
    reset: () => void;
  };
  resetScrollFollow: () => void;
  prepareForNewConversation: () => void;
  seekReadingTarget: (seconds: number) => number | null;
  confirmDialog?: (options: ConfirmDialogOptions) => Promise<boolean>;
}

export interface CreateChatTabDomainDeps {
  messages: HTMLElement;
  input: HTMLTextAreaElement;
  ui: ChatTabDomainUi;
  view: ChatTabViewAdapter;
  onConversationChanged: (change: ConversationChange) => void;
  onContextNotice: (notice: ConversationContextNotice) => void;
  renderHistoryList: () => void;
  storage?: StorageArea;
  clip: () => Partial<ClipState>;
  settings: () => Partial<Settings>;
  getPageUrl?: () => string;
  fetchContext?: ContextFetch;
  isSessionClosed: () => boolean;
  isReaderTranscribing: () => boolean;
  asrNotice: HTMLElement | null;
  pageBvid: () => string | null;
  startSubtitleFetch: (options?: StartSubtitleFetchOptions) => Promise<boolean>;
  subscribeStatusPhase: (listener: (phase: string) => void) => () => void;
  onWaitingChange?: (waiting: boolean) => void;
  onRetrySubtitleReady?: () => boolean | Promise<boolean>;
  hasPendingAutoResume?: () => boolean;
  startManualAsr?: () => Promise<void> | void;
  ensureOnDemandAsr?: () => Promise<EnsureOnDemandAsrResult>;
  getProviderId: () => string;
  getSelectedModel: () => string;
  getInputImages?: () => ImagePart[];
  takeInputImages?: (snapshot: ImagePart[]) => ImagePart[];
  getInputAttachments?: () => TextAttachmentPart[];
  takeInputAttachments?: (snapshot: TextAttachmentPart[]) => TextAttachmentPart[];
  getInputQuote?: () => ChatMessageQuote | null;
  takeInputQuote?: (snapshot: ChatMessageQuote) => boolean;
  canUseVideoFrameTool?: () => Promise<boolean>;
  captureCurrentVideoFrame?: CaptureCurrentVideoFrame;
  canUsePlayerControlTool?: () => boolean;
  executePlayerControl?: (
    command: VideoPlayerControlCommand,
    signal?: AbortSignal
  ) => Promise<VideoPlayerControlResult>;
  isNativeVideoActive?: () => boolean;
  getNativeVideoPayload?: () => NativeVideoContextPayload | null;
  onDisableNativeVideo?: () => void;
  getPlaybackCursorSeconds?: () => number | undefined;
  connectPort: () => Promise<ChatRuntimePort> | ChatRuntimePort;
  getSpeechVolume?: () => number | undefined;
  isLiveActive?: () => boolean;
  syncDebounceMs?: number;
  onSaveNote?: (
    historyIndex: number,
    raw: string,
    button: HTMLButtonElement
  ) => Promise<SaveNoteActionResult | boolean | void> | SaveNoteActionResult | boolean | void;
  onAppendToNote?: (
    historyIndex: number,
    raw: string,
    button: HTMLButtonElement
  ) => Promise<SaveNoteActionResult | boolean | void> | SaveNoteActionResult | boolean | void;
  getNoteExportTarget?: () => NoteExportTarget;
  getNoteDownloadSubdir?: () => string;
  executeNoteTool?: (
    request: ChatNoteToolRequestEvent,
    signal?: AbortSignal
  ) => Promise<ManageVideoNotesExecutionResult>;
  ensureCommunitySignals?: (options: {
    site: SiteId;
    videoId?: string;
    cid?: string;
    durationSeconds?: number;
    authorMid?: string;
    limit?: number;
    includeComments: boolean;
    includeDanmaku: boolean;
  }) => Promise<{ hotComments?: HotCommentsResult; danmaku?: DanmakuResult }>;
  onTurnCommitted?: (info: CommittedChatTurnInfo) => void;
  expandSlashSkill?: (skill: SlashSkillMeta, userInput: string) => ExpandedSlashSkillTurn;
  getAvailableSlashSkills?: () => SlashSkillDefinition[];
  consumeAttachedSlashSkill?: (expectedSkillId: string) => boolean;
  browserControl?: BrowserControl;
  getMcpSelection?: () => ChatMcpSelection | null;
  resolveProviderOrigin?: (providerId: string) => string | null;
  resolveCurrentProviderOrigin?: () => Promise<string | null | undefined> | string | null | undefined;
  requestHostPermissions?: (origins: string[]) => Promise<ProviderOriginsProxyResult>;
  checkHostPermission?: (origin: string) => Promise<HostPermissionResult>;
  getActiveDocument?: () => Document | null;
  onActiveDocumentChange?: (listener: () => void) => () => void;
  onSettingsClosed?: (listener: () => void) => () => void;
  generalStreamView?: GeneralStreamViewController;
}

export interface ChatTabDomain {
  followUps: ReturnType<typeof createChatRuntime>["followUps"];
  refreshFollowUps: () => void;
  canCompactConversation: ReturnType<typeof createChatRuntime>["canCompactConversation"];
  compactConversation: () => void;
  sendManualTurn: ReturnType<typeof createChatRuntime>["sendManualTurn"];
  sendTurn: (text: string, options?: SendTurnOptions) => Promise<SendVerdict>;
  stopActiveStream: () => void;
  settleTurn: () => Promise<void>;
  isTurnActive: () => boolean;
  isStreaming: () => boolean;
  recheckPermission: () => Promise<void>;
  invalidatePermissionRecovery: () => void;
  hasPendingPermissionRecovery: () => boolean;
  cancelUserMessageEdit: (opts?: { restoreFocus?: boolean }) => boolean;
  handleUserMessageEditEscape: (event: KeyboardEvent) => boolean;
  cancelSubtitleWait: () => void;
  isNoSubtitleBlocked: () => boolean;
  clearNoSubtitleBlock: () => void;
  syncNoSubtitleNotice: () => void;
  refreshAsrNotice: () => void;
  stopSpeech: () => void;
  closeImageViewer: (opts?: { restoreFocus?: boolean }) => void;
  setAutoScroll: (autoScroll: boolean) => void;
  scrollToBottom: (force?: boolean, opts?: { instant?: boolean; smoothFollow?: boolean }) => void;
  cancelScrollFollow: () => void;
  isScrollFollowActive: () => boolean;
  getTimestampNavDeps: () => TimestampNavDeps;
  loadConversations: () => Promise<void>;
  bindGeneralSession: (windowId: number) => Promise<void>;
  startGeneralNewSegment: () => void;
  syncGeneralSegment: (id: string) => void;
  deleteGeneralSegment: (segmentId: string) => Promise<boolean>;
  renderConversationReplay: () => void;
  restoreLatestConversation: () => Promise<boolean>;
  loadContextState: (opts?: LoadContextStateOptions) => Promise<boolean>;
  renderInitialState: () => void;
  scheduleLiveContextSync: (opts?: ScheduleLiveContextSyncOptions) => void;
  handleHostClipChanged: (opts?: { preserveInput?: boolean }) => void;
  startNewConversation: () => Promise<boolean>;
  openConversation: (id: string, opts?: { silentContextNotice?: boolean }) => Promise<boolean>;
  deleteConversation: (id: string) => Promise<ConversationDeletion | null>;
  clearConversations: () => Promise<void>;
  bindStatusBus: () => () => void;
  closeSession: (opts?: { resetRuntime?: boolean }) => void;
}

export function createChatTabDomain(deps: CreateChatTabDomainDeps): ChatTabDomain {
  let urlChangeSyncTimer = 0;
  let suppressInterruptViewResetDepth = 0;
  let contextLoadRenderSeq = 0;
  const syncDebounceMs = deps.syncDebounceMs ?? 120;
  const confirmPrompt = deps.view.confirmDialog ?? defaultConfirmDialog;
  let clipExit: Animation | null = null;
  let clipEnter: Animation | null = null;
  let pendingClipEnter = false;

  function finishClipExit(): void {
    if (!clipExit) return;
    clipExit.onfinish = clipExit.oncancel = null;
    clipExit.cancel();
    clipExit = null;
    deps.messages.replaceChildren();
    deps.messages.inert = false;
  }

  function cancelClipTransition(): void {
    finishClipExit();
    clipEnter?.cancel();
    clipEnter = null;
    pendingClipEnter = false;
  }

  function beginClipTransition(): void {
    cancelClipTransition();
    const { messages } = deps;
    if (
      !isNativeSidePanelHost() || !supportsWebAnimations(messages) ||
      prefersActiveReducedMotion(messages) || isPanelResizing(messages)
    ) return;
    pendingClipEnter = true;
    if (!messages.childElementCount) return;
    replay.invalidate();
    try {
      clipExit = messages.animate([{ opacity: 1 }, { opacity: 0 }], {
        duration: NAV_EXIT_DURATION_MS, easing: NAV_EXIT_EASING, fill: "forwards"
      });
    } catch {
      pendingClipEnter = false;
      return;
    }
    messages.inert = true;
    clipExit.onfinish = clipExit.oncancel = finishClipExit;
  }

  function cancelPendingSync(): void {
    if (urlChangeSyncTimer) {
      window.clearTimeout(urlChangeSyncTimer);
      urlChangeSyncTimer = 0;
    }
  }

  function resetConversationView(stateHtml = ""): void {
    finishClipExit();
    runtime.invalidatePermissionRecovery();
    replay.invalidate();
    deps.ui.autosizeInput();
    deps.messages.innerHTML = "";
    if (stateHtml) {
      const stateNode = resolveNodeDocument(deps.messages).createElement("div");
      stateNode.className = "chat-center-error";
      stateNode.innerHTML = stateHtml;
      deps.messages.appendChild(stateNode);
    }
    deps.view.suggestions.reset();
    runtime.setAutoScroll(true);
    runtime.scrollToBottom(true);
    deps.view.resetScrollFollow();
  }

  function renderInitialState(): void {
    if (pendingClipEnter) {
      finishClipExit();
      pendingClipEnter = false;
      clipEnter = animateNavFadeIn(deps.messages, 180);
    }
    if (!chatSessionState.contextData) {
      resetConversationView("当前页面不是支持的视频页，无法读取视频信息。");
      sendGate.syncNoSubtitleNotice();
      return;
    }
    if (!chatSessionState.providers.length || !deps.view.hasSelectableModels()) {
      deps.generalStreamView?.refresh(chatSessionState.chatHistory);
      resetConversationView(deps.view.getSetupStateHtml());
      sendGate.syncNoSubtitleNotice();
      return;
    }
    if (deps.generalStreamView || chatSessionState.chatHistory.length) {
      replay.render();
      sendGate.syncNoSubtitleNotice();
      return;
    }
    if (chatSessionState.contextData.isVideoContext === false) {
      resetConversationView(NON_VIDEO_CONTEXT_MESSAGE);
      sendGate.syncNoSubtitleNotice();
      return;
    }
    resetConversationView("");
    sendGate.syncNoSubtitleNotice();
  }

  function showSetupBlockedState(): void {
    const missing = defaultProviderMissingKey();
    if (missing && deps.view.hasSelectableModels() && deps.ui.onSetupRequired) {
      deps.ui.onSetupRequired("missing-key", missing.id);
      return;
    }
    resetConversationView(deps.view.getSetupStateHtml());
    deps.view.focusSetupAction?.();
    deps.ui.inputNotice.show("请先配置平台与模型，点击下方「前往设置」", 4000);
  }

  function detachForContextReset({ preserveInput = false }: { preserveInput?: boolean } = {}): void {
    suppressInterruptViewResetDepth += 1;
    try {
      store.detachForRestart(preserveInput ? { preserveStream: true } : undefined);
      runtime.refreshFollowUps();
    } finally {
      suppressInterruptViewResetDepth -= 1;
    }
    if (!preserveInput) {
      deps.input.value = "";
      deps.view.clearInputImages();
      deps.view.clearInputAttachments?.();
    }
  }

  function restoreLatestSilently(opts?: StreamInterruptOptions): Promise<boolean> {
    suppressInterruptViewResetDepth += 1;
    try {
      return store.restoreLatest(opts);
    } finally {
      suppressInterruptViewResetDepth -= 1;
    }
  }

  function scheduleLiveContextSync({ forceRefresh = true, preserveInput = false }: ScheduleLiveContextSyncOptions = {}): void {
    if (deps.isSessionClosed()) {
      return;
    }
    if (urlChangeSyncTimer) {
      window.clearTimeout(urlChangeSyncTimer);
    }
    urlChangeSyncTimer = window.setTimeout(() => {
      urlChangeSyncTimer = 0;
      if (deps.isSessionClosed()) {
        return;
      }
      void syncLiveContextState(forceRefresh, preserveInput);
    }, syncDebounceMs);
  }

  async function syncLiveContextState(forceRefresh = false, preserveInput = false): Promise<void> {
    if (deps.isSessionClosed()) {
      return;
    }
    const renderSeqBefore = contextLoadRenderSeq;
    const ok = await contextLoad.loadContextState({ forceRefresh, silent: true, preserveInput }).catch(() => false);
    if (deps.isSessionClosed() || runtime.isTurnActive()) {
      return;
    }
    if (isPinnedContextStrict(chatSessionState.currentConversationMeta)) {
      return;
    }
    if (ok && contextLoadRenderSeq > renderSeqBefore) {
      return;
    }
    if (
      !ok
      || !chatSessionState.contextData
      || !chatSessionState.providers.length
      || !deps.view.hasSelectableModels()
      || !chatSessionState.chatHistory.length
    ) {
      renderInitialState();
      return;
    }
    deps.view.suggestions.refresh();
    sendGate.syncNoSubtitleNotice();
  }

  async function startNewConversation(): Promise<boolean> {
    const turnActive = runtime.isTurnActive();
    const hasDraft = Boolean(deps.input.value);
    const imageCount = deps.view.getInputImageCount();
    const attachmentCount = deps.view.getInputAttachmentCount?.() ?? 0;
    if (turnActive || hasDraft || imageCount > 0 || attachmentCount > 0) {
      const risks: string[] = [];
      if (turnActive) risks.push("中断正在生成的回复");
      if (hasDraft) risks.push("清空未发送的草稿");
      if (imageCount > 0) risks.push(`移除 ${imageCount} 张已添加的图片`);
      if (attachmentCount > 0) risks.push(`移除 ${attachmentCount} 个已添加的文件`);
      const confirmed = await confirmPrompt({
        title: "新建会话",
        message: `新建会话会${risks.join("，")}。`,
        confirmText: "新建会话"
      });
      if (!confirmed) return false;
    }
    deps.view.prepareForNewConversation();
    await contextLoad.loadContextState({ forceRefresh: true, silent: true });
    if (chatSessionState.liveContextData) {
      applyLiveContextToMain();
    }
    detachForContextReset();
    renderInitialState();
    deps.input?.focus?.({ preventScroll: true });
    return true;
  }

  function getTimestampNavDeps(): TimestampNavDeps {
    const targetContextKey = String(
      chatSessionState.currentConversationMeta?.contextKey || chatSessionState.currentContextKey || ""
    ).trim();
    const resolveDanmakuDigest = () => {
      const turnDigest = runtime.getActiveTurnDanmakuDigest();
      if (turnDigest) {
        return turnDigest;
      }
      if (chatSessionState.currentConversationMeta?.danmakuDigest) {
        return chatSessionState.currentConversationMeta.danmakuDigest;
      }
      if (chatSessionState.contextData?.danmakuDigest) {
        return chatSessionState.contextData.danmakuDigest;
      }
      if (chatSessionState.currentConversationMeta?.resolvedContext?.danmakuDigest) {
        return chatSessionState.currentConversationMeta.resolvedContext.danmakuDigest;
      }
      const liveKey = String(chatSessionState.liveContextKey || "").trim();
      const isSameLiveVideo = !targetContextKey || !liveKey || targetContextKey === liveKey;
      const danmakuDisabledForActiveChat =
        Boolean(chatSessionState.currentConversationMeta) &&
        chatSessionState.contextData?.summaryIncludeDanmaku === false;
      if (isSameLiveVideo && !danmakuDisabledForActiveChat) {
        return deps.clip()?.danmakuDigest ?? null;
      }
      return null;
    };
    return {
      contextUrl: String(chatSessionState.contextData?.url || chatSessionState.currentConversationMeta?.contextUrl || "").trim(),
      isContextValid: () => {
        const liveKey = String(chatSessionState.liveContextKey || "").trim();
        const hasLiveVideo = chatSessionState.liveContextData ? chatSessionState.liveContextData.isVideoContext !== false : true;
        if (!hasLiveVideo) {
          return false;
        }
        return !targetContextKey || !liveKey || targetContextKey === liveKey;
      },
      notice: (message, autoHideMs) => deps.ui.messagesNotice.show(message, autoHideMs),
      seek: (seconds: number) => deps.view.seekReadingTarget(seconds),
      getSubtitlePreview: (seconds: number) => {
        const { contextData, currentConversationMeta, liveContextKey, liveContextData } = chatSessionState;
        const live = targetContextKey && targetContextKey === liveContextKey ? liveContextData : null;
        const clip = live && deps.clip();
        const bodies = new Set([
          contextData?.subtitleBody,
          currentConversationMeta?.resolvedContext?.subtitleBody,
          clip && buildContextKey(clip) === targetContextKey ? getRenderableSubtitleItems({ clip }) : undefined,
          live?.subtitleBody
        ]);
        for (const body of bodies) {
          const preview = findSubtitlePreviewAtTime(body, seconds);
          if (preview) return preview;
        }
        return null;
      },
      getDanmakuPreview: (seconds: number) => findDanmakuPreviewAtTime(resolveDanmakuDigest(), seconds),
      tooltipContainer: deps.messages
    };
  }

  const resolveConversationContext = createInProcessPinnedContextResolver({
    clip: deps.clip,
    settings: deps.settings,
    resolveNetwork: async (contextRef) => ({ ...(await resolveAiConversationContext(contextRef)) })
  });
  const store = createConversationStore({
    loadContextState: (opts) => contextLoad.loadContextState(opts),
    resolveAiConversationRef: (contextRef, purpose) =>
      purpose === "page" ? resolveAiConversationPageRef(contextRef) : resolveConversationContext(contextRef),
    onConversationChanged: (change) => {
      runtime.refreshFollowUps();
      deps.onConversationChanged(change);
      if (change.resetView) {
        renderInitialState();
      }
    },
    onStreamInterrupted: (opts) => {
      if (!opts?.preserveStream) {
        runtime.resetStreamState();
      }
      deps.ui.setStreamingUiState(false);
      if (suppressInterruptViewResetDepth === 0 && !pendingClipEnter) {
        resetConversationView();
      }
    },
    onContextNotice: deps.onContextNotice,
    ...(deps.storage !== undefined ? { storage: deps.storage } : {})
  });
  const contextLoad = createContextLoad({
    fetchContext:
      deps.fetchContext ??
      createInProcessContextFetch({
        clip: deps.clip,
        settings: deps.settings,
        ...(deps.getPageUrl !== undefined ? { url: deps.getPageUrl } : {})
      }),
    renderHistoryList: deps.renderHistoryList,
    renderInitialState: () => {
      contextLoadRenderSeq += 1;
      renderInitialState();
    },
    renderSuggestions: () => {
      deps.view.suggestions.refresh();
      sendGate.syncNoSubtitleNotice();
    },
    showStateMessage: (html) => resetConversationView(html),
    onContextChanged: ({ preserveInput }) => {
      detachForContextReset({ preserveInput });
    },
    restoreLatest: (opts) => restoreLatestSilently(opts),
    isStreaming: () => runtime.isStreaming(),
    hasPendingUserPrompt: () => runtime.hasPendingUserPrompt(),
    ...(deps.isLiveActive !== undefined ? { isLiveActive: deps.isLiveActive } : {})
  });
  const sendGate = createSendGate({
    loadContextState: (opts) => contextLoad.loadContextState(opts),
    hydratePinned: (opts) => store.hydratePinned(opts),
    inputNotice: deps.ui.inputNotice,
    replayInFlight: () => replay?.inFlight ?? null,
    isSessionClosed: deps.isSessionClosed,
    isReaderTranscribing: deps.isReaderTranscribing,
    asrNotice: deps.asrNotice,
    pageBvid: deps.pageBvid,
    clip: () => deps.clip() as ClipState,
    startSubtitleFetch: deps.startSubtitleFetch,
    subscribeStatusPhase: deps.subscribeStatusPhase,
    ...(deps.isNativeVideoActive !== undefined ? { isNativeVideoActive: deps.isNativeVideoActive } : {}),
    ...(deps.onWaitingChange !== undefined ? { onWaitingChange: deps.onWaitingChange } : {}),
    ...(deps.onRetrySubtitleReady !== undefined ? { onRetrySubtitleReady: deps.onRetrySubtitleReady } : {}),
    ...(deps.hasPendingAutoResume !== undefined ? { hasPendingAutoResume: deps.hasPendingAutoResume } : {}),
    ...(deps.startManualAsr !== undefined ? { startManualAsr: deps.startManualAsr } : {}),
    ...(deps.ensureOnDemandAsr !== undefined ? { ensureOnDemandAsr: deps.ensureOnDemandAsr } : {}),
    getAsrAutoFallback: () => deps.settings().asrAutoFallback
  });
  const defaultExecuteNoteTool = createVideoNotesToolExecutor();
  const defaultEnsureCommunitySignals = async (options: {
    site: SiteId;
    videoId?: string;
    cid?: string;
    durationSeconds?: number;
    authorMid?: string;
    limit?: number;
    includeComments: boolean;
    includeDanmaku: boolean;
  }) =>
    ensureContextCommunitySignals({
      ...options,
      activeClip: deps.clip(),
      refresh: false,
      notifyPresenter: false
    });
  const runtime = createChatRuntime({
    onGeneralHistoryChange: deps.renderHistoryList,
    messages: deps.messages,
    input: deps.input,
    store,
    ui: {
      ...deps.ui,
      resetSuggestions: deps.view.suggestions.reset,
      showSetupBlockedState
    },
    onAutoScrollReset: () => deps.view.resetScrollFollow(),
    ensureCurrentContextForSend: sendGate.ensureContextForSend,
    getProviderId: deps.getProviderId,
    getSelectedModel: deps.getSelectedModel,
    ...(deps.getInputImages !== undefined ? { getInputImages: deps.getInputImages } : {}),
    ...(deps.takeInputImages !== undefined ? { takeInputImages: deps.takeInputImages } : {}),
    ...(deps.getInputAttachments !== undefined ? { getInputAttachments: deps.getInputAttachments } : {}),
    ...(deps.takeInputAttachments !== undefined ? { takeInputAttachments: deps.takeInputAttachments } : {}),
    ...(deps.getInputQuote !== undefined ? { getInputQuote: deps.getInputQuote } : {}),
    ...(deps.takeInputQuote !== undefined ? { takeInputQuote: deps.takeInputQuote } : {}),
    ...(deps.canUseVideoFrameTool !== undefined ? { canUseVideoFrameTool: deps.canUseVideoFrameTool } : {}),
    ...(deps.captureCurrentVideoFrame !== undefined ? { captureCurrentVideoFrame: deps.captureCurrentVideoFrame } : {}),
    ...(deps.canUsePlayerControlTool !== undefined ? { canUsePlayerControlTool: deps.canUsePlayerControlTool } : {}),
    ...(deps.executePlayerControl !== undefined ? { executePlayerControl: deps.executePlayerControl } : {}),
    ...(deps.getNativeVideoPayload !== undefined ? { getNativeVideoPayload: deps.getNativeVideoPayload } : {}),
    ...(deps.onDisableNativeVideo !== undefined ? { onDisableNativeVideo: deps.onDisableNativeVideo } : {}),
    ...(deps.getPlaybackCursorSeconds !== undefined ? { getPlaybackCursorSeconds: deps.getPlaybackCursorSeconds } : {}),
    getTimestampNavDeps,
    connectPort: deps.connectPort,
    isCostGuardEnabled: () => deps.settings().enableCostGuard === true,
    shouldSuggestQuestions: () => deps.settings().autoGenerateQuestions !== false,
    getFollowUpMode: () => deps.settings().chatFollowUpMode,
    getSendOnEnter: () => deps.settings().chatSendOnEnter,
    ...(deps.getSpeechVolume !== undefined ? { getSpeechVolume: deps.getSpeechVolume } : {}),
    ...(deps.onSaveNote !== undefined ? { onSaveNote: deps.onSaveNote } : {}),
    ...(deps.onAppendToNote !== undefined ? { onAppendToNote: deps.onAppendToNote } : {}),
    ...(deps.getNoteExportTarget !== undefined ? { getNoteExportTarget: deps.getNoteExportTarget } : {}),
    getNoteDownloadSubdir: () => {
      const currentSettings = deps.settings();
      const configuredTarget =
        deps.getNoteExportTarget !== undefined
          ? normalizeNoteExportTarget(deps.getNoteExportTarget())
          : normalizeNoteExportTarget(currentSettings.noteExportTarget);
      if (configuredTarget !== "download") {
        return "";
      }
      return deps.getNoteDownloadSubdir !== undefined
        ? String(deps.getNoteDownloadSubdir() || "").trim()
        : resolveEffectiveNoteDownloadSubdir(currentSettings);
    },
    executeNoteTool: deps.executeNoteTool ?? defaultExecuteNoteTool,
    ensureCommunitySignals: deps.ensureCommunitySignals ?? defaultEnsureCommunitySignals,
    ...(deps.onTurnCommitted !== undefined ? { onTurnCommitted: deps.onTurnCommitted } : {}),
    ...(deps.expandSlashSkill !== undefined ? { expandSlashSkill: deps.expandSlashSkill } : {}),
    ...(deps.getAvailableSlashSkills !== undefined ? { getAvailableSlashSkills: deps.getAvailableSlashSkills } : {}),
    ...(deps.consumeAttachedSlashSkill !== undefined
      ? { consumeAttachedSlashSkill: deps.consumeAttachedSlashSkill }
      : {}),
    ...(deps.browserControl ? { browserControl: deps.browserControl } : {}),
    ...(deps.getMcpSelection !== undefined ? { getMcpSelection: deps.getMcpSelection } : {}),
    isSessionClosed: deps.isSessionClosed,
    ...(deps.resolveProviderOrigin !== undefined ? { resolveProviderOrigin: deps.resolveProviderOrigin } : {}),
    ...(deps.resolveCurrentProviderOrigin !== undefined
      ? { resolveCurrentProviderOrigin: deps.resolveCurrentProviderOrigin }
      : {}),
    ...(deps.requestHostPermissions !== undefined ? { requestHostPermissions: deps.requestHostPermissions } : {}),
    ...(deps.checkHostPermission !== undefined ? { checkHostPermission: deps.checkHostPermission } : {}),
    ...(deps.getActiveDocument !== undefined ? { getActiveDocument: deps.getActiveDocument } : {}),
    ...(deps.onActiveDocumentChange !== undefined ? { onActiveDocumentChange: deps.onActiveDocumentChange } : {}),
    ...(deps.onSettingsClosed !== undefined ? { onSettingsClosed: deps.onSettingsClosed } : {}),
    onEditRollbackReplay: () => replay.render(),
    ...(deps.generalStreamView ? { generalStreamView: deps.generalStreamView } : {}),
    smoothStream: true
  });
  const replay = createConversationReplay({
    renderer: runtime,
    updateLayout: deps.ui.autosizeInput,
    clearSuggestions: deps.view.suggestions.clear,
    resetSuggestions: deps.view.suggestions.reset,
    ...(deps.generalStreamView ? { generalStreamView: deps.generalStreamView } : {})
  });

  function openConversation(id: string, opts?: { silentContextNotice?: boolean }): Promise<boolean> {
    runtime.invalidatePermissionRecovery();
    runtime.stopSpeech();
    return store.applyById(id, opts);
  }

  function handleHostClipChanged(opts?: { preserveInput?: boolean }): void {
    runtime.invalidatePermissionRecovery();
    sendGate.cancel();
    beginClipTransition();
    store.detachForRestart();
    runtime.refreshFollowUps();
    scheduleLiveContextSync({ forceRefresh: true, preserveInput: Boolean(opts?.preserveInput) });
  }

  function bindStatusBus(): () => void {
    sendGate.bindStatusBus();
    return () => sendGate.unbindStatusBus();
  }

  function closeSession({ resetRuntime = true }: { resetRuntime?: boolean } = {}): void {
    cancelPendingSync();
    cancelClipTransition();
    runtime.invalidatePermissionRecovery();
    if (!resetRuntime) {
      return;
    }
    runtime.resetStreamState();
    deps.ui.setStreamingUiState(false);
    deps.view.resetScrollFollow();
    sendGate.cancel();
    deps.onWaitingChange?.(false);
    replay.invalidate();
    detachConversationIdentity();
    runtime.refreshFollowUps();
    deps.messages.innerHTML = "";
    deps.messages.scrollTop = 0;
    syncScrollTopRecedeState(deps.messages);
    sendGate.refreshAsrNotice();
  }

  return {
    followUps: runtime.followUps,
    refreshFollowUps: runtime.refreshFollowUps,
    canCompactConversation: () => !deps.isLiveActive?.() && runtime.canCompactConversation(),
    compactConversation: runtime.compactConversation,
    sendManualTurn: (text, options, reverse) => {
      cancelClipTransition();
      return runtime.sendManualTurn(text, options, reverse);
    },
    sendTurn: (text, options) => {
      cancelClipTransition();
      return runtime.sendTurn(text, options);
    },
    stopActiveStream: runtime.stopActiveStream,
    settleTurn: runtime.settleTurn,
    isTurnActive: runtime.isTurnActive,
    isStreaming: runtime.isStreaming,
    recheckPermission: runtime.recheckPermission,
    invalidatePermissionRecovery: runtime.invalidatePermissionRecovery,
    hasPendingPermissionRecovery: runtime.hasPendingPermissionRecovery,
    cancelUserMessageEdit: runtime.cancelUserMessageEdit,
    handleUserMessageEditEscape: runtime.handleUserMessageEditEscape,
    cancelSubtitleWait: sendGate.cancel,
    isNoSubtitleBlocked: sendGate.isNoSubtitleBlocked,
    clearNoSubtitleBlock: sendGate.clearNoSubtitleBlock,
    syncNoSubtitleNotice: sendGate.syncNoSubtitleNotice,
    refreshAsrNotice: sendGate.refreshAsrNotice,
    stopSpeech: runtime.stopSpeech,
    closeImageViewer: runtime.closeImageViewer,
    setAutoScroll: runtime.setAutoScroll,
    scrollToBottom: runtime.scrollToBottom,
    cancelScrollFollow: runtime.cancelScrollFollow,
    isScrollFollowActive: runtime.isScrollFollowActive,
    getTimestampNavDeps,
    loadConversations: store.loadAll,
    bindGeneralSession: (windowId) => runtime.bindGeneralSession(windowId),
    startGeneralNewSegment: runtime.startGeneralNewSegment,
    syncGeneralSegment: runtime.syncGeneralSegment,
    async deleteGeneralSegment(segmentId: string) {
      const confirmed = await confirmPrompt({
        message: "确定删除这段通用对话吗？删除后无法恢复。",
        confirmText: "删除",
        danger: true
      });
      if (!confirmed || runtime.isTurnActive()) return false;
      const updated = await deleteGeneralSegmentEntry(segmentId);
      if (!updated) return false;
      applyConversationIdentity({ history: updated });
      replay.render();
      runtime.forgetGeneralSegment(segmentId);
      deps.renderHistoryList();
      return true;
    },
    renderConversationReplay: () => replay.render(),
    restoreLatestConversation: () => restoreLatestSilently(),
    loadContextState: contextLoad.loadContextState,
    renderInitialState,
    scheduleLiveContextSync,
    handleHostClipChanged,
    startNewConversation,
    openConversation,
    deleteConversation: store.deleteById,
    clearConversations: store.clearAll,
    bindStatusBus,
    closeSession
  };
}
