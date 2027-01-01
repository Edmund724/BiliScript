import { imagesEqual } from "./composer-draft.js";
import { bindQuizProgress } from "@biliscript/reader/ui/native-widget-render";
import { createFollowUpQueue, type PendingMessage, type RequestSelection } from "./follow-ups.js";
import type { ChatFollowUpMode, SendTurnOptions, SendVerdict, TurnContextOverride } from "@biliscript/reader/chat/send-options";
import type { PersistCurrentOptions } from "./conversation-store.js";
export type { SendTurnOptions, SendVerdict, TurnContextOverride } from "@biliscript/reader/chat/send-options";
import { DEFAULT_SETTINGS, type NoteExportTarget } from "@biliscript/core/settings/defaults";
import { normalizeVideoQuestions } from "@biliscript/core/ai/video-questions";
import { biliChatInputs } from "@biliscript/core/bilibili/chat-input";
import type { TimestampNavDeps } from "@biliscript/reader/ui/timestamp-nav";
import { isTagElement } from "@biliscript/reader/shared/cross-doc";
import {
  formatDanmakuIssueNotice,
  formatHotCommentsIssueNotice
} from "@biliscript/core/shared/community-prompt";
import { compactDanmakuDigest } from "@biliscript/core/shared/danmaku-digest";
import { detectSiteFromUrl, getSiteCapabilities, normalizeSiteId, type SiteId } from "@biliscript/reader/shared/site";
import type { DanmakuDigest, DanmakuResult, HotCommentsResult } from "@biliscript/core/shared/video-dto";
import {
  getHostPermissionGateStatus,
  toPermissionMatchPattern,
  type HostPermissionResult,
  type ProviderOriginsProxyResult
} from "../core/host-permissions.js";
import { createHostPermissionRecovery } from "../reader/host-permission-recovery.js";
import type { AiContext, CaptureCurrentVideoFrame, ImagePart } from "@biliscript/core/ai/types";
import { textAttachmentsEqual, type TextAttachmentPart } from "@biliscript/core/shared/text-attachments";
import type { ManageVideoNotesExecutionResult } from "../ai/manage-video-notes-tool.js";
import type { NativeVideoContextPayload } from "@biliscript/core/ai/youtube-native-video";
import { formatNativeVideoRuntimeError } from "@biliscript/core/ai/native-video-error";
import { isSummaryAnchorValidForMessages, shouldInvalidateSummaryAnchor } from "@biliscript/core/ai/compaction";
import { applyCompactionResult, createHistoryCompaction } from "./history-compaction.js";
import { buildContextKey, generateConversationId } from "@biliscript/core/ai/conversation";
import {
  isGeneralMainStreamId,
  type ChatSessionUserMessage,
  type GeneralPageAnchor,
  type GeneralSegmentBoundary
} from "@biliscript/core/ai/conversation-types";
import {
  extractSegmentMessages,
  findLatestSegmentId,
  getMessageSegmentId,
  historyBeforeGeneralReplacement,
  isGeneralNewSegmentCommand,
  resolveGeneralSegmentDecision, videoSegmentId
} from "@biliscript/core/ai/general-stream";
import type { GeneralStreamViewController } from "@biliscript/reader/chat/general-stream-view";
import { buildBrowserScope, currentBrowserTarget, type BrowserControl } from "../browser/scope.js";
import {
  getPageSelection,
  getGeneralPrimaryPageAnchor,
  prepareSharedPages,
  setGeneralBrowserLocked
} from "../general/composer.js";
import { generalPanel } from "../general/panel-link.js";
import { snapshotGeneralSegment } from "../general/segment-history.js";
import { createChatSession } from "../general/session.js";
import { GENERAL_SESSION_PORT } from "../general/session-protocol.js";
import { confirmDialog } from "@biliscript/reader/ui/confirm-dialog";
import {
  appendChatHistory,
  applyConversationIdentity,
  chatSessionState,
  clearConversationIdentity,
  ensureConversationId,
  type ChatSessionMessage
} from "@biliscript/reader/chat/chat-state";
import {
  approveToolForSession,
  getSessionApprovedTools,
  syncSessionToolApprovalConversation
} from "@biliscript/reader/chat/tool-approval-state";
import type { ChatMcpSelection } from "./mcp-prefs.js";
import type { SlashSkillMeta } from "@biliscript/reader/chat/conversation-types";
import {
  buildQuoteInjectedOutgoingPrompt,
  quotesEqual,
  type ChatMessageQuote
} from "@biliscript/reader/chat/message-quote";
import type { ExpandedSlashSkillTurn, SlashSkillDefinition } from "./slash-skills.js";
import {
  createUserMessageEditController,
  planUserMessageTruncate,
  type UserMessageEditSubmitPayload
} from "@biliscript/reader/chat/user-message-edit";
import { consumeRuntimeLastError } from "../shared/messaging.js";
import { readErrorMessage } from "@biliscript/core/shared/error-helpers";
import { logError } from "@biliscript/core/shared/logging";
import {
  isChatPortMessage,
  type ChatNoteToolRequestEvent,
  type ChatPortMessage,
  type ChatTranscriptMode,
  type ChatTurnKind
} from "./protocol.js";
import type {
  VideoPlayerControlCommand,
  VideoPlayerControlResult
} from "@biliscript/core/shared/video-player-control";
import type { GateOutcome } from "./send-gate.js";
import type { ChatNoticeSlot } from "@biliscript/reader/views/chat-notices";
import { classifyOverviewSetupError, type OverviewSetupErrorClass } from "@biliscript/core/settings/overview-setup-error";
import { resolveChatThinkingLevel } from "@biliscript/core/settings/thinking-levels";
import { createChatStreamRenderer, type ChatAssistantTurn, type ChatInPlaceSession } from "@biliscript/reader/chat/chat-stream-render";
import type { SaveNoteActionResult } from "@biliscript/reader/chat/render/message-actions";
import { imageUnsupportedErrorHint } from "./image-support.js";
import { createChatSpeechController, type ChatSpeechEngine } from "./chat-speech.js";
import { dispatchNoteExport } from "../notes/export-actions.js";
import {
  bindCapturedFramesToMessage,
  capturedVideoFramesToCandidates,
  getCapturedFramesForHistoryIndex,
  getCapturedFramesForMessage,
  type NoteKeyframeCandidate
} from "@biliscript/reader/notes/turn-frame-cache";

const STREAM_SLOW_NOTICE_MS = 15000;
const STREAM_SLOW_NOTICE_TEXT = "模型响应较慢，可能正在思考，请稍候…";

export type { ChatTurnKind, ChatTranscriptMode };

export const TURN_SETTLE_FALLBACK_MS = 4000;
export const CHAT_PERMISSION_READY_TEXT = "权限已就绪，点击重试";

export interface ChatRuntimePort {
  name: string;
  postMessage(message: unknown): void;
  disconnect(): void;
  onMessage: {
    addListener(listener: (message: unknown) => void): void;
  };
  onDisconnect: {
    addListener(listener: () => void): void;
  };
}

export type { ChatPortMessage };

export interface ChatRuntimeStore {
  isCurrent(id: string): boolean;
  persistCurrent(opts?: PersistCurrentOptions): Promise<void>;
}

export interface ChatRuntimeUi {
  onNewChat?: () => Promise<void>;
  setStreamingUiState: (isStreaming: boolean, options?: { stopping?: boolean }) => void;
  messagesNotice: ChatNoticeSlot;
  inputNotice: ChatNoticeSlot;
  hideHistoryPopover: () => void;
  removeCenteredState: () => void;
  removeSuggestions: () => void;
  resetSuggestions?: () => void;
  showSetupBlockedState: () => void;
  autosizeInput: () => void;
  onTurnFailedRestoreDraft?: (draft: {
    text: string;
    images: ImagePart[];
    attachments?: TextAttachmentPart[];
    isSetupError: boolean;
    wasNativeVideoTurn?: boolean;
    slashSkill?: SlashSkillMeta;
    userInput?: string;
    quote?: ChatMessageQuote;
  }) => void;
  onSetupRequired?: (errorClass: OverviewSetupErrorClass, providerId: string) => void;
}

export interface CommittedChatTurnInfo {
  raw: string;
  historyIndex: number;
  message: ChatSessionMessage;
  stopped: boolean;
  capturedFrames: NoteKeyframeCandidate[];
  turnKind: ChatTurnKind;
  transcriptMode?: ChatTranscriptMode;
  wasNativeVideoTurn?: boolean;
  expectedClipSignature: string;
}

export interface CreateChatRuntimeDeps {
  messages: HTMLElement;
  input: HTMLTextAreaElement;
  store: ChatRuntimeStore;
  ui: ChatRuntimeUi;
  ensureCurrentContextForSend: (hasLinkedVideo: boolean) => Promise<GateOutcome>;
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
  getNativeVideoPayload?: () => NativeVideoContextPayload | null;
  onDisableNativeVideo?: () => void;
  getPlaybackCursorSeconds?: () => number | undefined;
  getTimestampNavDeps: () => TimestampNavDeps;
  connectPort: () => Promise<ChatRuntimePort> | ChatRuntimePort;
  isCostGuardEnabled?: () => boolean;
  shouldSuggestQuestions?: () => boolean;
  getFollowUpMode?: () => ChatFollowUpMode | undefined;
  getSendOnEnter?: () => boolean | undefined;
  confirmCostGuard?: (message: string) => boolean | Promise<boolean>;
  confirmRegenerationContext?: (message: string) => boolean | Promise<boolean>;
  speechEngine?: ChatSpeechEngine;
  getSpeechVolume?: () => number | undefined;
  smoothStream?: boolean;
  onAutoScrollReset?: () => void;
  onContinue?: (historyIndex: number, node: HTMLDivElement) => void;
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
  onEditRollbackReplay?: () => void;
  generalStreamView?: GeneralStreamViewController;
  onHistoryChange?: () => void;
  isSessionClosed?: () => boolean;
  resolveProviderOrigin?: (providerId: string) => string | null;
  resolveCurrentProviderOrigin?: () => Promise<string | null | undefined> | string | null | undefined;
  requestHostPermissions?: (origins: string[]) => Promise<ProviderOriginsProxyResult>;
  checkHostPermission?: (origin: string) => Promise<HostPermissionResult>;
  getActiveDocument?: () => Document | null;
  onActiveDocumentChange?: (listener: () => void) => () => void;
  onSettingsClosed?: (listener: () => void) => () => void;
}

class PendingToolRequests {
  private readonly controllers = new Map<string, AbortController>();

  cancel(requestId: string): void {
    const controller = this.controllers.get(requestId);
    this.controllers.delete(requestId);
    controller?.abort();
  }

  abortAll(): void {
    for (const controller of this.controllers.values()) controller.abort();
    this.controllers.clear();
  }

  async run<T extends object>(
    requestId: string,
    execute: (signal: AbortSignal) => Promise<T> | T,
    onResult: (result: T) => void,
    onError: (message: string) => void
  ): Promise<void> {
    const controller = new AbortController();
    this.controllers.get(requestId)?.abort();
    this.controllers.set(requestId, controller);
    try {
      const task = execute(controller.signal);
      const result = "then" in task ? await task : task;
      if (!controller.signal.aborted && this.controllers.get(requestId) === controller) onResult(result);
    } catch (error) {
      if (controller.signal.aborted) return;
      try {
        onError(readErrorMessage(error, String(error)));
      } catch {}
    } finally {
      if (this.controllers.get(requestId) === controller) this.controllers.delete(requestId);
    }
  }
}

function createTurnToolRequests() {
  return {
    videoFrames: new PendingToolRequests(),
    playerControls: new PendingToolRequests(),
    noteTools: new PendingToolRequests(),
    communityFetches: new PendingToolRequests()
  };
}

export function createChatRuntime(deps: CreateChatRuntimeDeps) {
  type BranchKind = "regenerate" | "continue-empty" | "continue-append";
  interface ActiveBranch {
    kind: BranchKind;
    originalHistory: ChatSessionMessage[];
    userIndex: number;
    historyIndex: number;
    initialRaw: string;
    userPrompt: string;
    hasNewOutput: boolean;
    context: AiContext | null;
    contextKey: string;
    contextMismatched: boolean;
    session: ChatInPlaceSession;
  }

  interface ActiveTurnState {
    generalTurnId?: string;
    selection: RequestSelection;
    submitted: PendingMessage[];
    pendingSteer?: { requestId: string; batch: PendingMessage[] };
    prefix: ChatSessionMessage[];
    earlierNodes: HTMLDivElement[];
    supplements: Array<{ message: ChatSessionMessage; node: HTMLDivElement | null }>;
    assistant: ChatAssistantTurn;
    port: ChatRuntimePort | null;
    conversationId: string;
    providerId: string;
    kind: ChatTurnKind;
    expectedClipSignature: string;
    userNode: HTMLDivElement | null;
    userPrompt: string;
    outgoingPrompt: string;
    biliVideos: string[];
    webSources?: { title: string; url: string }[];
    slashSkill: SlashSkillMeta | undefined;
    userInput: string;
    quote: ChatMessageQuote | undefined;
    images: ImagePart[];
    attachments: TextAttachmentPart[];
    preserveInputDraft: boolean;
    forceWebSearch: boolean;
    clearSummaryAnchorOnCommit: boolean;
    contextOverride: TurnContextOverride | undefined;
    contextKey: string;
    generalMessageId?: string;
    edit?: PendingEdit;
    generalSegmentId?: string;
    generalSegmentBoundary?: GeneralSegmentBoundary;
    generalPageAnchor?: GeneralPageAnchor;
    generalCreatedAt?: number;
    generalActiveHistory?: ChatSessionMessage[];
    transcriptMode: ChatTranscriptMode | undefined;
    danmakuDigest: DanmakuDigest | null;
    wasNativeVideo: boolean;
    toolMessages: ChatSessionMessage[];
    capturedFrames: NoteKeyframeCandidate[];
    truncatedNotice: string;
    checkHistory?: boolean;
    slowNoticeTimer: number;
    firstTokenReceived: boolean;
    toolGeneration: number;
    pendingTools: ReturnType<typeof createTurnToolRequests>;
    pendingApprovalIds: Set<string>;
    toolCalls: Set<string>;
  }

  interface PendingEdit {
    conversationId: string;
    replaceFrom: number;
    original: ChatSessionUserMessage;
    originalLength: number;
    kept: ChatSessionMessage[];
  }
  type TurnSubmission = { options: SendTurnOptions; biliVideos?: string[]; edit?: PendingEdit } & (
    | { batch?: PendingMessage[]; retryDraft?: never }
    | { batch?: never; retryDraft: Pick<ActiveTurnState, "images" | "attachments"> }
  );

  let activeTurnState: ActiveTurnState | null = null;
  let sessionWindowId: number | undefined;
  let chatSession: ReturnType<typeof createChatSession> | undefined;
  deps.browserControl?.listen(enabled => {
    setGeneralBrowserLocked(enabled);
    if (chatSession) chatSession.setBrowser(enabled);
    else if (!enabled) activeTurnState?.port?.postMessage({ action: "browser-disable" });
  });
  let activeBranch: ActiveBranch | null = null;
  let lastResolvedTranscriptMode: { conversationId: string; mode: ChatTranscriptMode } | null = null;
  let sendInFlight = false;
  let pendingSettles: Array<() => void> = [];
  let stopWhenPortReady = false;
  let settleWatchdogTimer = 0;
  let acceptanceEpoch = 0;
  let lastAckedContextKey: string | null = null;
  const compaction = createHistoryCompaction(deps, isTurnActive);

  interface PendingPermissionTurn {
    turn: ChatAssistantTurn;
    node: HTMLDivElement;
    conversationId: string;
    contextKey: string;
    errorText: string;
    retry: () => void;
  }

  let permissionReadyTurnNode: HTMLElement | null = null;

  function resolveProviderOrigin(providerId: string): string | null {
    const id = String(providerId || "").trim();
    if (deps.resolveProviderOrigin) {
      return toPermissionMatchPattern(deps.resolveProviderOrigin(id));
    }
    if (!id) {
      return null;
    }
    const provider = chatSessionState.providers.find((item) => String(item.id || "").trim() === id);
    return toPermissionMatchPattern(provider?.baseUrl);
  }

  const permissionRecovery = createHostPermissionRecovery<PendingPermissionTurn>({
    isCurrent: (pending) =>
      !deps.isSessionClosed?.() &&
      chatSessionState.currentConversationId === pending.conversationId &&
      String(chatSessionState.currentContextKey || "") === pending.contextKey &&
      pending.node.isConnected,
    canGrant: () => !isTurnActive(),
    resolveCurrentOrigin: async () => {
      if (deps.resolveCurrentProviderOrigin) {
        const rawOrigin = await deps.resolveCurrentProviderOrigin();
        return rawOrigin === undefined ? undefined : rawOrigin ? toPermissionMatchPattern(rawOrigin) : null;
      }
      const currentProviderId = String(deps.getProviderId() || "").trim();
      const provider = chatSessionState.providers.find(
        (item) => String(item.id || "").trim() === currentProviderId
      );
      if (!provider) {
        return undefined;
      }
      return toPermissionMatchPattern(provider.baseUrl);
    },
    onGrantStart: (pending) => {
      pending.turn.updateFailure?.(pending.errorText, {
        onGrantPermission: grantTailPermission,
        grantingPermission: true
      });
    },
    onGranted: (pending, { trigger }) => {
      if (trigger === "grant") {
        permissionReadyTurnNode = null;
        pending.retry();
        return;
      }
      permissionReadyTurnNode = pending.node;
      pending.turn.updateFailure?.(CHAT_PERMISSION_READY_TEXT, {
        onRetry: pending.retry
      });
    },
    onGrantDenied: (pending, { errorText }) => {
      pending.errorText = `错误：${errorText}`;
      pending.turn.updateFailure?.(pending.errorText, {
        onGrantPermission: grantTailPermission,
        grantingPermission: false
      });
    },
    onOriginChanged: (pending, { errorText }) => {
      pending.errorText = `错误：${errorText}`;
      pending.turn.updateFailure?.(pending.errorText, {
        onGrantPermission: grantTailPermission,
        grantingPermission: false
      });
    },
    onTerminalError: (pending, { errorText }) => {
      permissionReadyTurnNode = null;
      pending.turn.updateFailure?.(`错误：${errorText}`, {
        onRetry: pending.retry
      });
    },
    onOriginUnresolved: (pending) => {
      permissionReadyTurnNode = null;
      pending.turn.updateFailure?.(pending.errorText, {
        onRetry: pending.retry
      });
    },
    ...(deps.requestHostPermissions ? { requestHostPermissions: deps.requestHostPermissions } : {}),
    ...(deps.checkHostPermission ? { checkHostPermission: deps.checkHostPermission } : {}),
    ...(deps.getActiveDocument ? { getActiveDocument: deps.getActiveDocument } : {}),
    ...(deps.onActiveDocumentChange ? { onActiveDocumentChange: deps.onActiveDocumentChange } : {}),
    ...(deps.onSettingsClosed ? { onSettingsClosed: deps.onSettingsClosed } : {})
  });

  function invalidatePermissionRecovery(): void {
    permissionReadyTurnNode = null;
    permissionRecovery.invalidate();
  }

  function hasPendingPermissionRecovery(): boolean {
    return permissionRecovery.getState().armed || Boolean(permissionReadyTurnNode?.isConnected);
  }

  function grantTailPermission(): void {
    permissionRecovery.grant();
  }

  function recheckPermission(): Promise<void> {
    return permissionRecovery.recheck();
  }

  const segment = () => deps.generalStreamView?.currentId ?? "";
  const queue = createFollowUpQueue({
    segment,
    conversation: () => chatSessionState.currentConversationId,
    mode: () => deps.getFollowUpMode?.() ?? DEFAULT_SETTINGS.chatFollowUpMode,
    busy: isTurnActive,
    notice: message => deps.ui.inputNotice.show(message, 4000),
    send: batch => {
      const last = batch.at(-1);
      if (!last) return Promise.resolve("ignored");
      return sendTurn(last.prompt, { ...last.options, preserveInputDraft: true }, { text: last.text, batch });
    }
  });

  function selection(forceWebSearch: boolean): RequestSelection {
    return {
      providerId: deps.getProviderId(),
      model: deps.getSelectedModel(),
      thinkingLevel: resolveChatThinkingLevel(chatSessionState.chatThinkingLevel),
      webSearchEnabled: forceWebSearch || chatSessionState.webSearchEnabled === true,
      browserEnabled: deps.browserControl?.enabled() === true,
      pageSelection: getPageSelection(),
      mcpSelection: deps.getMcpSelection?.() ?? null,
      videoContextRemoved: chatSessionState.videoContextRemoved,
      nativeVideo: isGeneralChat() || chatSessionState.videoContextRemoved ? null : deps.getNativeVideoPayload?.() ?? null,
      contextKey: chatSessionState.currentContextKey
    };
  }

  async function sendManualTurn(text: string, options: SendTurnOptions = {}, reverse = false): Promise<SendVerdict> {
    const input = options.followUpEdit?.text ?? (options.slashSkill ? options.userInput ?? "" : text);
    if (deps.ui.onNewChat && !options.slashSkill && !options.quote && !options.outgoingPrompt &&
        isGeneralNewSegmentCommand(input) && !deps.getInputImages?.().length && !deps.getInputAttachments?.().length) {
      if (isTurnActive()) {
        deps.ui.inputNotice.show("当前回复尚未完成，请等回复完成或停止生成后再开启新话题。", 4000);
        return "blocked";
      }
      deps.input.value = "";
      deps.ui.autosizeInput();
      chatSession?.publish();
      await deps.ui.onNewChat();
      return "accepted";
    }
    if (!isTurnActive()) return sendTurn(text, options, { text: input });
    if (chatSession?.isRemote()) {
      deps.ui.inputNotice.show("另一处正在生成回答，请在发起提问的窗口排队，或等回答结束后再发送。", 4000);
      return "blocked";
    }
    const conversationId = chatSessionState.currentConversationId;
    if (!activeTurnState || !conversationId || activeTurnState.conversationId !== conversationId) return "ignored";
    const snapshot = selection(Boolean(options.forceWebSearch));
    if (!snapshot.providerId || !snapshot.model) {
      deps.ui.showSetupBlockedState();
      return "blocked";
    }
    const images = deps.getInputImages?.() ?? [];
    const attachments = deps.getInputAttachments?.() ?? [];
    const detail = [
      options.slashSkill && "/" + options.slashSkill.command,
      options.quote && "引用",
      images.length && images.length + " 张图片",
      ...attachments.map(file => file.name)
    ].filter(Boolean).join(" · ");
    queue.enqueue({
      conversationId, segmentId: segment(), selection: snapshot, options, detail,
      ...(snapshot.browserEnabled && (!options.turnKind || options.turnKind === "user")
        ? { browserTarget: currentBrowserTarget() } : {}),
      text: options.followUpEdit?.text ?? text,
      prompt: text.trim(),
      context: chatSessionState.contextData ? { ...chatSessionState.contextData } : null,
      cursor: deps.getPlaybackCursorSeconds?.(),
      images: images.slice(), attachments: attachments.slice()
    }, reverse);
    deps.input.value = "";
    if (images.length) deps.takeInputImages?.(images);
    if (attachments.length) deps.takeInputAttachments?.(attachments);
    if (options.slashSkill) deps.consumeAttachedSlashSkill?.(options.slashSkill.id);
    deps.ui.autosizeInput();
    chatSession?.publish();
    return "accepted";
  }

  function isTurnActive(): boolean {
    return sendInFlight || isStreaming();
  }

  function resolveTurnSettles(): void {
    if (settleWatchdogTimer) {
      window.clearTimeout(settleWatchdogTimer);
      settleWatchdogTimer = 0;
    }
    stopWhenPortReady = false;
    if (!pendingSettles.length) {
      return;
    }
    const resolvers = pendingSettles;
    pendingSettles = [];
    for (const resolveSettle of resolvers) {
      resolveSettle();
    }
  }

  function requestTurnStop(): void {
    queue.pause();
    if (chatSession?.isRemote()) {
      chatSession.stopRemote();
      return;
    }
    if (!isStreaming()) {
      if (sendInFlight) {
        stopWhenPortReady = true;
      }
      return;
    }
    stopStreamNow();
  }

  function flushDeferredTurnStop(): boolean {
    if (!stopWhenPortReady) {
      return false;
    }
    stopWhenPortReady = false;
    requestTurnStop();
    return true;
  }

  function armStopWatchdog(mode: "stop" | "settle"): void {
    if (settleWatchdogTimer) {
      return;
    }
    settleWatchdogTimer = window.setTimeout(() => {
      settleWatchdogTimer = 0;
      if (mode === "stop" && activeTurnState) {
        handleAssistantStopped(activeTurnState, "已停止生成");
        return;
      }
      resetStreamState();
      setStreamingUiState(false);
      resolveTurnSettles();
    }, TURN_SETTLE_FALLBACK_MS);
  }

  function waitForTurn(): Promise<void> {
    if (!isTurnActive()) return Promise.resolve();
    return new Promise<void>(resolve => { pendingSettles.push(resolve); });
  }

  function settleTurn(): Promise<void> {
    if (!isTurnActive()) {
      return Promise.resolve();
    }
    const settledPromise = waitForTurn();
    armStopWatchdog("settle");
    requestTurnStop();
    return settledPromise;
  }

  async function sendTurnInternal(text: string, submission: TurnSubmission): Promise<SendVerdict> {
    const prompt = String(text ?? "").trim();
    if (!prompt || isTurnActive()) {
      return "ignored";
    }
    invalidatePermissionRecovery();
    sendInFlight = true;
    let verdict: SendVerdict;
    try {
      verdict = await runAcceptance(prompt, submission);
    } finally {
      sendInFlight = false;
    }
    if (verdict === "blocked") {
      resolveTurnSettles();
    }
    return verdict;
  }

  function setStreamingUiState(isStreaming: boolean, { stopping = false }: { stopping?: boolean } = {}): void {
    deps.ui.setStreamingUiState(isStreaming, { stopping });
    messageArea.setRegenerationDisabled(isStreaming || isTurnActive() || activeBranch !== null);
  }
  function noteBranchOutput(chunk: unknown): void {
    if (activeBranch && String(chunk ?? "").length > 0) {
      activeBranch.hasNewOutput = true;
    }
  }
  function getBranchSliceEnd(branch: ActiveBranch): number {
    return branch.kind === "continue-append" ? branch.historyIndex : branch.userIndex + 1;
  }
  function buildBranchRequestHistory(branch: ActiveBranch): ChatSessionMessage[] {
    if (branch.kind === "continue-append") {
      const userMessage = branch.originalHistory[branch.userIndex];
      return [
        ...branch.originalHistory.slice(0, branch.userIndex),
        ...(userMessage !== undefined ? [userMessage] : []),
        { role: "assistant", content: branch.initialRaw, ...(userMessage?.segmentId ? { segmentId: userMessage.segmentId } : {}) }
      ];
    }
    return branch.originalHistory.slice(0, branch.userIndex);
  }
  function settleActiveBranchSession(committed: boolean): void {
    if (!activeBranch) {
      return;
    }
    if (committed) {
      activeBranch.session.commit();
      if (chatSession) deps.onEditRollbackReplay?.();
    } else {
      activeBranch.session.restore();
    }
  }
  function releaseTurn(current: ActiveTurnState | null): void {
    activeTurnState = null;
    activeBranch = null;
    if (!current) return;
    clearStreamRuntimeState(current);
    for (const requests of Object.values(current.pendingTools)) requests.abortAll();
    try { current.port?.disconnect(); } catch {}
  }

  const speech = createChatSpeechController({
    ...(deps.speechEngine !== undefined ? { engine: deps.speechEngine } : {}),
    ...(deps.getSpeechVolume !== undefined ? { getVolume: deps.getSpeechVolume } : {}),
    onError: (message) => deps.ui.messagesNotice.show(message, 4000)
  });
  async function saveNoteAssistant(
    historyIndex: number,
    raw: string,
    button: HTMLButtonElement
  ): Promise<SaveNoteActionResult | boolean | void> {
    if (deps.onSaveNote) {
      return deps.onSaveNote(historyIndex, raw, button);
    }
    const indexedFrames = getCapturedFramesForHistoryIndex(historyIndex);
    const message = chatSessionState.chatHistory[historyIndex];
    const capturedFrames = indexedFrames.length ? indexedFrames : getCapturedFramesForMessage(message);
    const result = await dispatchNoteExport({
      aiNoteMarkdown: raw,
      capturedFrames
    });
    if (!result.ok) {
      return {
        ok: false,
        error: result.error || "导出笔记失败"
      };
    }
    if (result.target === "obsidian") {
      return {
        ok: true,
        label: result.usedClipboardFallback ? "已复制并唤起 Obsidian" : "已唤起 Obsidian"
      };
    }
    return {
      ok: true,
      label: "已导出笔记"
    };
  }

  const userMessageEdit = createUserMessageEditController({
    getSendOnEnter: () => deps.getSendOnEnter?.(),
    getHistoryMessage: (historyIndex) => {
      const item = chatSessionState.chatHistory[historyIndex];
      return item?.role === "user" ? item : null;
    },
    ...(deps.getAvailableSlashSkills !== undefined
      ? { getAvailableSkills: deps.getAvailableSlashSkills }
      : {}),
    onSubmit: (payload) => submitEditedUserMessage(payload)
  });

  const { scrollToBottom, setAutoScroll, cancelScrollFollow, isScrollFollowActive, messageArea } = createChatStreamRenderer({
    ...deps,
    onEditUserMessage: (historyIndex, node) => {
      userMessageEdit.open(historyIndex, node);
    },
    onRegenerate: (historyIndex, node) => startBranch("regenerate", historyIndex, node),
    onContinue: (historyIndex, node) => {
      deps.onContinue?.(historyIndex, node);
      startBranch("continue", historyIndex, node);
    },
    onSaveNote: saveNoteAssistant,
    ...(deps.onAppendToNote !== undefined ? { onAppendToNote: deps.onAppendToNote } : {}),
    onNotice: (message) => deps.ui.messagesNotice.show(message, 4000),
    ...speech.actions,
    onClear: () => {
      invalidatePermissionRecovery();
      speech.stop();
    },
    isRegenerationDisabled: () => isTurnActive() || activeBranch !== null
  });

  function isGeneralChat(): boolean {
    return chatSessionState.currentContextKey === "general" && chatSessionState.contextData?.isVideoContext === false;
  }

  function unbindChatSession(): void {
    if (!chatSession) return;
    chatSession.dispose();
    chatSession = undefined;
    if (activeTurnState) resetStreamState();
  }

  async function bindChatSession(windowId: number): Promise<void> {
    const sessionId = chatSessionState.currentConversationId;
    sessionWindowId = windowId;
    if (!sessionId) {
      unbindChatSession();
      return;
    }
    if (chatSession?.sessionId !== sessionId || chatSession.windowId !== windowId) {
      unbindChatSession();
      const enableBrowser = deps.browserControl?.enabled();
      chatSession = createChatSession({
        sessionId,
        segmentId: isGeneralChat() ? segment() : videoSegmentId(sessionId),
        windowId,
        messages: deps.messages,
        messageArea,
        ui: deps.ui,
        setStreaming(active) {
          setStreamingUiState(active);
          if (!active) resolveTurnSettles();
        },
        replay: () => deps.onEditRollbackReplay?.(),
        onBrowserChange: enabled => {
          setGeneralBrowserLocked(enabled);
          deps.browserControl?.sync(enabled);
        },
        isSegmentVisible: id => !isGeneralChat() || id === segment(),
        onHistoryChange: () => deps.onHistoryChange?.()
      });
      const binding = chatSession;
      await binding.bind();
      if (enableBrowser && binding === chatSession) binding.setBrowser(true);
      return;
    }
    await chatSession.bind();
  }

  function syncGeneralSegment(id: string): void {
    chatSession?.selectSegment(id);
    queue.publish();
  }

  function forgetGeneralSegment(id: string): void {
    chatSession?.forgetSegment(id);
    queue.forgetSegment(id);
  }

  function startGeneralNewSegment(): void {
    if (!isGeneralChat()) return;
    if (isTurnActive()) {
      deps.ui.inputNotice.show("请等回复完成或停止生成后再开始新聊天。", 4000);
      return;
    }
    deps.generalStreamView?.newSegment();
  }

  function dispatchChatPortMessage(current: ActiveTurnState, msg: ChatPortMessage, port: ChatRuntimePort): void {
    if (typeof msg.cachedContextKey === "string" && msg.cachedContextKey) {
      lastAckedContextKey = msg.cachedContextKey;
    }
    if (msg.transcriptMode === "full" || msg.transcriptMode === "hybrid") {
      current.transcriptMode = msg.transcriptMode;
      if (current.conversationId) {
        lastResolvedTranscriptMode = {
          conversationId: current.conversationId,
          mode: msg.transcriptMode
        };
        if (
          chatSessionState.currentConversationId === current.conversationId &&
          chatSessionState.currentConversationMeta
        ) {
          applyConversationIdentity({
            meta: {
              ...chatSessionState.currentConversationMeta,
              transcriptMode: msg.transcriptMode
            }
          });
        }
      }
    }
    switch (msg.type) {
      case "steer-request": {
        if (Date.now() >= msg.expiresAt) return;
        const batch = !activeBranch && current.kind === "user" && deps.store.isCurrent(current.conversationId) &&
          current.selection.pageSelection === getPageSelection() ? queue.steers(current.selection) : [];
        current.pendingSteer = { requestId: msg.requestId, batch };
        port.postMessage({ action: "steer-result", requestId: msg.requestId, prompts: batch.map(item => item.prompt) });
        return;
      }
      case "steer-accepted": {
        const pending = current.pendingSteer;
        if (!pending || pending.requestId !== msg.requestId || pending.batch.length !== msg.messages.length) return;
        delete current.pendingSteer;
        const accepted = pending.batch.filter((item, i) => item.prompt === msg.messages[i]?.content);
        queue.consume(accepted);
        current.submitted.push(...accepted);
        for (const item of msg.messages) {
          const message: ChatSessionMessage = {
            ...item, role: "user", contextKey: current.contextKey,
            ...(current.generalSegmentId ? { segmentId: current.generalSegmentId } : {})
          };
          current.toolMessages.push(message);
          const node = messageArea.appendUserMessage(item.content, { messageId: item.id, source: "live" }) ?? null;
          if (node) current.assistant.node?.before(node);
          current.supplements.push({ node, message });
        }
        return;
      }
      case "video-frame-cancel":
        current.pendingTools.videoFrames.cancel(msg.requestId);
        return;
      case "note-tool-cancel":
        current.pendingTools.noteTools.cancel(msg.requestId);
        return;
      case "community-fetch-cancel":
        current.pendingTools.communityFetches.cancel(msg.requestId);
        return;
      case "community-fetch-request": {
        const isDanmaku = msg.kind === "danmaku";
        void current.pendingTools.communityFetches.run(
          msg.requestId,
          () => {
            if (!deps.ensureCommunitySignals) {
              throw new Error("当前页面不支持按需拉取社区内容");
            }
            return deps.ensureCommunitySignals({
              site: isDanmaku ? "bilibili" : "youtube",
              ...(msg.videoId ? { videoId: msg.videoId } : {}),
              ...(msg.cid ? { cid: msg.cid } : {}),
              ...(msg.durationSeconds !== undefined ? { durationSeconds: msg.durationSeconds } : {}),
              ...(msg.authorMid ? { authorMid: msg.authorMid } : {}),
              ...(msg.limit !== undefined ? { limit: msg.limit } : {}),
              includeComments: !isDanmaku,
              includeDanmaku: isDanmaku
            });
          },
          signals => {
            if (activeTurnState !== current) return;
            if (isDanmaku) {
              const dm = signals.danmaku ?? { digest: null, status: "empty" as const };
              const compacted = compactDanmakuDigest(dm.digest);
              if (compacted) {
                current.danmakuDigest = compacted;
              }
              port.postMessage({
                action: "community-fetch-result",
                requestId: msg.requestId,
                kind: "danmaku",
                digest: dm.digest,
                status: dm.status,
                ...(dm.error ? { error: dm.error } : {})
              });
            } else {
              const cm = signals.hotComments ?? { comments: [], status: "empty" as const };
              port.postMessage({
                action: "community-fetch-result",
                requestId: msg.requestId,
                kind: "hot-comments",
                comments: Array.isArray(cm.comments) ? cm.comments : [],
                status: cm.status,
                ...(cm.error ? { error: cm.error } : {}),
                ...(cm.disabled === true ? { disabled: true } : {})
              });
            }
          },
          errMsg => {
            if (activeTurnState !== current) return;
            port.postMessage(
              msg.kind === "danmaku"
                ? {
                    action: "community-fetch-result",
                    requestId: msg.requestId,
                    kind: "danmaku",
                    digest: null,
                    status: "fetch_failed",
                    error: errMsg
                  }
                : {
                    action: "community-fetch-result",
                    requestId: msg.requestId,
                    kind: "hot-comments",
                    comments: [],
                    status: "fetch_failed",
                    error: errMsg
                  }
            );
          }
        );
        return;
      }
      case "note-tool-request": {
        void current.pendingTools.noteTools.run(
          msg.requestId,
          signal => {
            if (!deps.executeNoteTool) {
              throw new Error("当前环境不支持视频笔记工具执行");
            }
            return deps.executeNoteTool(msg, signal);
          },
          result => {
            port.postMessage({
              action: "note-tool-result",
              requestId: msg.requestId,
              ok: result.ok,
              content: result.content,
              ...(result.meta !== undefined ? { meta: result.meta } : {}),
              ...(result.resultCount !== undefined ? { resultCount: result.resultCount } : {}),
              ...(result.error !== undefined ? { error: result.error } : {})
            });
          },
          errMsg => {
            port.postMessage({
              action: "note-tool-result",
              requestId: msg.requestId,
              ok: false,
              content: `视频笔记操作失败：${errMsg}`,
              error: errMsg
            });
          }
        );
        return;
      }
      case "video-frame-request": {
        void current.pendingTools.videoFrames.run(
          msg.requestId,
          signal => {
            if (!deps.captureCurrentVideoFrame) {
              throw new Error("当前页面不支持视频截图");
            }
            const captureRequest = Array.isArray(msg.times)
              ? {
                  times: msg.times,
                  ...(msg.spanSeconds !== undefined ? { spanSeconds: msg.spanSeconds } : {}),
                  ...(msg.maxFrames !== undefined ? { maxFrames: msg.maxFrames } : {}),
                  ...(msg.detail !== undefined ? { detail: msg.detail } : {}),
                  ...(msg.sheetMode === "storyboard" || msg.sheetMode === "slides" || msg.sheetMode === "peaks"
                    ? { sheetMode: msg.sheetMode }
                    : {})
                }
              : msg.targetTime !== undefined
                ? msg.detail !== undefined
                  ? { times: [msg.targetTime], detail: msg.detail }
                  : msg.targetTime
                : msg.detail !== undefined
                  ? { detail: msg.detail }
                  : undefined;
            return deps.captureCurrentVideoFrame(captureRequest, signal);
          },
          captureResult => {
            const capturedCandidates = capturedVideoFramesToCandidates(captureResult);
            if (capturedCandidates.length > 0) {
              current.capturedFrames.push(...capturedCandidates);
            }
            port.postMessage({
              action: "video-frame-result",
              requestId: msg.requestId,
              ...(Array.isArray(captureResult)
                ? { frames: captureResult }
                : {
                    image: captureResult.image,
                    currentTime: captureResult.currentTime,
                    ...(captureResult.detail !== undefined ? { detail: captureResult.detail } : {}),
                    ...(captureResult.sourceResolution !== undefined
                      ? { sourceResolution: captureResult.sourceResolution }
                      : {}),
                    ...(captureResult.outputResolution !== undefined
                      ? { outputResolution: captureResult.outputResolution }
                      : {}),
                    ...(captureResult.qualityWarning !== undefined
                      ? { qualityWarning: captureResult.qualityWarning }
                      : {})
                  })
            });
          },
          errMsg => {
            port.postMessage({
              action: "video-frame-result",
              requestId: msg.requestId,
              error: errMsg
            });
          }
        );
        return;
      }
      case "player-control-cancel":
        current.pendingTools.playerControls.cancel(msg.requestId);
        return;
      case "player-control-request": {
        void current.pendingTools.playerControls.run<VideoPlayerControlResult>(
          msg.requestId,
          signal =>
            deps.executePlayerControl
              ? deps.executePlayerControl(msg.command, signal)
              : { ok: false, action: msg.command.action, error: "当前页面不支持播放器控制" },
          result => {
            if (activeTurnState !== current) return;
            port.postMessage({
              action: "player-control-result",
              requestId: msg.requestId,
              result
            });
          },
          errMsg => {
            if (activeTurnState !== current) return;
            port.postMessage({
              action: "player-control-result",
              requestId: msg.requestId,
              result: {
                ok: false,
                action: msg.command.action,
                error: errMsg
              }
            });
          }
        );
        return;
      }
      case "reasoning":
        handleFirstStreamToken(current);
        noteBranchOutput(msg.data);
        current.assistant.appendThinking(msg.data);
        return;
      case "token":
        handleFirstStreamToken(current);
        noteBranchOutput(msg.data);
        current.assistant.appendToken(msg.data);
        return;
      case "token-batch":
        handleFirstStreamToken(current);
        for (const token of Array.isArray(msg.data) ? msg.data : []) {
          if (typeof token === "string") {
            noteBranchOutput(token);
            current.assistant.appendToken(token);
          }
        }
        return;
      case "stream-reset": {
        const nextGeneration = typeof msg.generation === "number" ? msg.generation : current.toolGeneration + 1;
        if (nextGeneration <= current.toolGeneration) {
          return;
        }
        current.toolGeneration = nextGeneration;
        delete current.pendingSteer;
        current.toolMessages = current.supplements.map(entry => entry.message);
        current.truncatedNotice = "";
        if (activeBranch) {
          activeBranch.hasNewOutput = false;
        }
        current.toolCalls.clear();
        current.pendingApprovalIds.clear();
        current.assistant.reset();
        return;
      }
      case "done":
        current.checkHistory = msg.checkHistory === true;
        finalizeAssistant(current, normalizeVideoQuestions(msg.questions));
        return;
      case "stopped":
        handleAssistantStopped(current, msg.reason || "已停止生成");
        return;
      case "error": {
        if (msg.code === "subtitle-body-missing") {
          lastAckedContextKey = null;
        }
        const hostPermissionStatus = getHostPermissionGateStatus(msg.error);
        const setupErrorClass = hostPermissionStatus === null ? classifyOverviewSetupError(msg.error) : null;
        const setupProviderId = current.providerId;
        showAssistantError(current, msg.error || "未知错误");
        if (setupErrorClass) {
          deps.ui.onSetupRequired?.(setupErrorClass, setupProviderId);
        }
        return;
      }
      case "notice":
        if (msg.code === "truncated") {
          current.truncatedNotice = String(msg.data || "");
        } else if (msg.code === "retry") {
          clearStreamSlowNoticeTimer(current);
          current.assistant.setStatusNotice?.(msg.data);
          scrollToBottom(false, { smoothFollow: true });
        } else {
          deps.ui.messagesNotice.show(msg.data, 4000);
        }
        return;
      case "tool-approval-request": {
        if (typeof msg.generation === "number" && msg.generation !== current.toolGeneration) {
          return;
        }
        const requestConvId = current.conversationId;
        current.pendingApprovalIds.add(msg.requestId);
        clearStreamSlowNoticeTimer(current);
        current.assistant.setStatusNotice?.(null);
        current.assistant.showToolApproval?.(msg, (decision) => {
          current.pendingApprovalIds.delete(msg.requestId);
          if (decision === "allow-session" && requestConvId) {
            approveToolForSession(requestConvId, msg.approvalKey);
          }
          if (activeTurnState === current) {
            try {
              port.postMessage({
                action: "tool-approval-result",
                requestId: msg.requestId,
                decision
              });
            } catch {
            }
            if (!current.toolCalls.size && !current.pendingApprovalIds.size && !current.firstTokenReceived) {
              armStreamSlowNoticeTimer(current);
            }
          }
        });
        return;
      }
      case "tool-approval-cancel": {
        if (typeof msg.generation === "number" && msg.generation !== current.toolGeneration) {
          return;
        }
        current.pendingApprovalIds.delete(msg.requestId);
        current.assistant.cancelToolApproval?.(msg.requestId);
        return;
      }
      case "tool-status": {
        if (typeof msg.generation === "number" && msg.generation !== current.toolGeneration) {
          return;
        }
        const activityId = msg.callId || `${msg.tool || "web_search"}:${msg.query}`;
        if (msg.status === "searching") {
          current.toolCalls.add(activityId);
          clearStreamSlowNoticeTimer(current);
          current.assistant.setStatusNotice?.(null);
        } else {
          current.toolCalls.delete(activityId);
          if (!current.toolCalls.size && !current.pendingApprovalIds.size && !current.firstTokenReceived) {
            armStreamSlowNoticeTimer(current);
          }
        }
        current.assistant.applySearchStatus(msg);
        return;
      }
      case "tool-turn":
        if (typeof msg.generation === "number" && msg.generation !== current.toolGeneration) {
          return;
        }
        if (Array.isArray(msg.messages)) {
          const consumedThinking = current.assistant.consumeSegmentThinking?.() ?? "";
          let attachedThinking = false;
          const validMessages = msg.messages
            .filter(
              (m): m is ChatSessionMessage =>
                Boolean(m && typeof m === "object") &&
                (m.role === "user" || m.role === "assistant" || m.role === "tool")
            )
            .map((m) => {
              if (
                !attachedThinking &&
                m.role === "assistant" &&
                Array.isArray(m.tool_calls) &&
                m.tool_calls.length > 0 &&
                !(typeof m.thinking === "string" && m.thinking.trim()) &&
                consumedThinking.trim()
              ) {
                attachedThinking = true;
                return { ...m, thinking: consumedThinking };
              }
              return m;
            });
          current.toolMessages.push(...validMessages);
        }
        return;
      case "cost-guard": {
        if (deps.isCostGuardEnabled && !deps.isCostGuardEnabled()) {
          try {
            port.postMessage({ action: "cost-guard-confirm", ok: true });
          } catch {
          }
          return;
        }
        const confirmCostGuard =
          deps.confirmCostGuard ||
          ((message: string) =>
            confirmDialog({
              title: "确认 AI 对话长视频分析",
              message,
              confirmText: "继续",
              allowHostPortal: true
            }));
        const guardMessage =
          typeof msg.data?.message === "string" && msg.data.message
            ? msg.data.message
            : "当前视频较长，进行「AI 对话」全片分析预计需要多次调用，是否继续？";
        void Promise.resolve(confirmCostGuard(guardMessage)).then((ok) => {
          try {
            port.postMessage({ action: "cost-guard-confirm", ok: Boolean(ok) });
          } catch {
          }
        });
        return;
      }
      case "compact-history-result":
        applyCompactionResult(msg);
        return;
      default: {
        const _exhaustive: never = msg;
        void _exhaustive;
        return;
      }
    }
  }

  async function sendTurn(text: string, options?: SendTurnOptions, manual?: {
    text: string; batch?: PendingMessage[]; edit?: PendingEdit
  }): Promise<SendVerdict> {
    messageArea.setRegenerationDisabled(true);
    try {
      return await sendTurnInternal(text, {
        options: options ?? {},
        ...(manual?.batch ? { batch: manual.batch } : {}),
        ...(manual?.edit ? { edit: manual.edit } : {}),
        ...(manual && (options?.turnKind ?? "user") === "user" ? {
          biliVideos: biliChatInputs([manual.text, ...options?.collectionLinks ?? []].join("\n"))
        } : {})
      });
    } finally {
      if (!isTurnActive()) {
        messageArea.setRegenerationDisabled(false);
      }
    }
  }

  function resolveBranchContext(originalHistory: ChatSessionMessage[], userIndex: number): {
    context: AiContext | null;
    contextKey: string;
    contextMismatched: boolean;
  } | null {
    const userMessage = originalHistory[userIndex];
    const meta = chatSessionState.currentConversationMeta;
    const contextKey = String(userMessage?.contextKey || meta?.contextKey || chatSessionState.currentContextKey || "").trim();
    const contextCandidates = [
      meta?.resolvedContext,
      ...(!meta || meta.resolvedContext || isGeneralChat() ? [chatSessionState.contextData] : [])
    ];
    const originalContext = contextKey
      ? contextCandidates.find((candidate) => candidate && buildContextKey(candidate) === contextKey)
      : meta?.resolvedContext || chatSessionState.contextData;
    if (contextKey && !originalContext) {
      return null;
    }
    const currentPageKey = String(chatSessionState.liveContextKey || chatSessionState.currentContextKey || "").trim();
    return {
      context: originalContext ? { ...originalContext } : null,
      contextKey,
      contextMismatched: Boolean(contextKey && currentPageKey && contextKey !== currentPageKey)
    };
  }

  function startBranch(action: "regenerate" | "continue", historyIndex: number, node: HTMLDivElement): void {
    if (isTurnActive() || activeBranch) {
      return;
    }
    invalidatePermissionRecovery();
    const originalHistory = [...chatSessionState.chatHistory];
    const targetMessage = originalHistory[historyIndex];
    if (targetMessage?.role !== "assistant") {
      return;
    }
    let userIndex = historyIndex - 1;
    while (userIndex >= 0 && originalHistory[userIndex]?.role !== "user") {
      userIndex -= 1;
    }
    if (userIndex < 0) {
      return;
    }
    const userPrompt = originalHistory[userIndex]?.content?.trim() || "";
    if (!userPrompt) {
      return;
    }
    const branchContext = resolveBranchContext(originalHistory, userIndex);
    if (!branchContext) {
      deps.ui.messagesNotice.show(
        action === "regenerate"
          ? "原消息的视频或分P上下文不可用，无法重新生成。"
          : "原消息的视频或分P上下文不可用，无法继续生成。",
        4000
      );
      return;
    }
    speech.stop();
    const isRegenerate = action === "regenerate";
    const hasBody = !isRegenerate && Boolean(targetMessage.content?.trim());
    const kind: BranchKind = isRegenerate
      ? "regenerate"
      : hasBody
        ? "continue-append"
        : "continue-empty";
    const initialRaw = kind === "continue-append" ? targetMessage.content! : "";
    const initialThinking = isRegenerate ? "" : (targetMessage.thinking || "");
    const branch: ActiveBranch = {
      kind,
      originalHistory,
      userIndex,
      historyIndex,
      initialRaw,
      userPrompt,
      hasNewOutput: false,
      context: branchContext.context,
      contextKey: branchContext.contextKey,
      contextMismatched: branchContext.contextMismatched,
      session: messageArea.beginInPlaceTurn(node, {
        mode: isRegenerate ? "replace" : "continue",
        initialRaw,
        thinking: initialThinking
      })
    };
    activeBranch = branch;
    messageArea.setRegenerationDisabled(true);
    const sendPrompt = kind === "continue-append" ? "继续" : userPrompt;
    const branchUser = originalHistory[userIndex];
    let options: SendTurnOptions = {};
    let biliVideos: string[] = [];
    if (
      (kind === "regenerate" || kind === "continue-empty") &&
      branchUser?.role === "user"
    ) {
      if (branchUser.slashSkill && deps.expandSlashSkill) {
        const expanded = deps.expandSlashSkill(branchUser.slashSkill, branchUser.userInput ?? "");
        options = {
          outgoingPrompt: buildQuoteInjectedOutgoingPrompt(expanded.outgoingPrompt, branchUser.quote),
          forceWebSearch: expanded.forceWebSearch,
          turnKind: expanded.turnKind
        };
      } else if (branchUser.quote) {
        options = {
          outgoingPrompt: buildQuoteInjectedOutgoingPrompt(userPrompt, branchUser.quote)
        };
      }
      if ((options.turnKind ?? "user") === "user") {
        biliVideos = biliChatInputs(branchUser.slashSkill ? branchUser.userInput ?? "" : userPrompt);
      }
    }
    void sendTurnInternal(sendPrompt, { options, biliVideos }).then((verdict) => {
      if (verdict === "accepted" || activeBranch !== branch) {
        return;
      }
      branch.session.restore();
      activeBranch = null;
      messageArea.setRegenerationDisabled(false);
    });
  }

  async function submitEditedUserMessage(payload: UserMessageEditSubmitPayload): Promise<boolean> {
    invalidatePermissionRecovery();
    const providerId = deps.getProviderId();
    const selectedModel = deps.getSelectedModel();
    if (!providerId || !selectedModel) {
      deps.ui.showSetupBlockedState();
      return false;
    }

    const initialConversationId = chatSessionState.currentConversationId;
    if (isTurnActive()) {
      await settleTurn();
    }
    if (chatSessionState.currentConversationId !== initialConversationId) {
      return false;
    }

    const originalHistory = [...chatSessionState.chatHistory];
    const original = originalHistory[payload.historyIndex];
    if (original?.role !== "user") return false;
    if (isGeneralMainStreamId(initialConversationId) && !original.id) {
      deps.ui.messagesNotice.show("找不到原消息的标识，请重新打开对话再编辑。", 4000);
      return false;
    }

    const branchContext = resolveBranchContext(originalHistory, payload.historyIndex);
    if (!branchContext) {
      deps.ui.messagesNotice.show("原消息的视频或分P上下文不可用，无法编辑重发。", 4000);
      return false;
    }
    if (branchContext.contextMismatched) {
      const confirmBranchContext =
        deps.confirmRegenerationContext ||
        ((message: string) =>
          confirmDialog({
            message,
            confirmText: "继续重发"
          }));
      const confirmed = await Promise.resolve(
        confirmBranchContext("当前页面与原消息的视频或分P不一致。编辑重发将使用原消息的上下文，是否继续？")
      );
      if (!confirmed || chatSessionState.currentConversationId !== initialConversationId) {
        return false;
      }
    }

    const plan = planUserMessageTruncate(
      originalHistory,
      chatSessionState.currentConversationMeta?.summaryAnchor,
      payload.historyIndex
    );
    if (!plan) {
      return false;
    }

    speech.stop();

    let historyContent = payload.text.trim();
    let sendOpts: SendTurnOptions = {
      preserveInputDraft: true,
      overrideImages: payload.images.map((img) => ({ ...img })),
      overrideContext: {
        context: branchContext.context ? { ...branchContext.context } : null,
        contextKey: branchContext.contextKey,
        contextMismatched: branchContext.contextMismatched
      },
      clearSummaryAnchorOnCommit: plan.shouldClearSummaryAnchor
    };

    if (payload.slashSkill) {
      if (deps.expandSlashSkill) {
        const expanded = deps.expandSlashSkill(payload.slashSkill, payload.text);
        historyContent = expanded.historyContent;
        sendOpts = {
          ...sendOpts,
          slashSkill: expanded.skillMeta,
          userInput: expanded.userInput,
          outgoingPrompt: expanded.outgoingPrompt,
          turnKind: expanded.turnKind,
          forceWebSearch: expanded.forceWebSearch
        };
      } else {
        const trimmed = payload.text.trim();
        historyContent = trimmed ? `/${payload.slashSkill.command} ${trimmed}` : `/${payload.slashSkill.command}`;
        sendOpts = {
          ...sendOpts,
          slashSkill: payload.slashSkill,
          userInput: trimmed,
          outgoingPrompt: historyContent
        };
      }
    }

    if (payload.quote) {
      const baseOutgoing = sendOpts.outgoingPrompt ?? historyContent;
      sendOpts = {
        ...sendOpts,
        quote: { ...payload.quote },
        outgoingPrompt: buildQuoteInjectedOutgoingPrompt(baseOutgoing, payload.quote)
      };
    }

    if (!historyContent) {
      return false;
    }

    const edit: PendingEdit = {
      conversationId: initialConversationId,
      replaceFrom: payload.historyIndex,
      original,
      originalLength: originalHistory.length,
      kept: isGeneralMainStreamId(initialConversationId)
        ? historyBeforeGeneralReplacement(originalHistory, payload.historyIndex)
        : plan.truncatedHistory
    };
    return await sendTurn(historyContent, sendOpts, { text: payload.text, edit }) === "accepted";
  }

  function editIsCurrent(edit: PendingEdit): boolean {
    const history = chatSessionState.chatHistory;
    return deps.store.isCurrent(edit.conversationId) && history.length === edit.originalLength &&
      history[edit.replaceFrom] === edit.original;
  }

  async function runAcceptance(
    text: string,
    { options: sendOptions, batch = [], retryDraft, biliVideos = [], edit }: TurnSubmission
  ): Promise<SendVerdict> {
    const queued = batch.at(-1);
    const epoch = acceptanceEpoch;
    const preserveInputDraft = Boolean(sendOptions.preserveInputDraft);
    const interactionAnchor = sendOptions.interactionAnchor;
    let releaseReservation: (() => void) | undefined;
    try {
      deps.ui.hideHistoryPopover();

      const snapshot = queued?.selection ?? selection(Boolean(sendOptions.forceWebSearch));
      const { videoContextRemoved } = snapshot;
      if (videoContextRemoved !== chatSessionState.videoContextRemoved) {
        deps.ui.inputNotice.show("视频引用已改变，请恢复原来的引用状态后继续发送待发消息。", 5000);
        return "blocked";
      }
      const { providerId, model: selectedModel } = snapshot;
      if (!providerId || !selectedModel) {
        deps.ui.showSetupBlockedState();
        return "blocked";
      }

      const browserEnabled = snapshot.browserEnabled && (!sendOptions.turnKind || sendOptions.turnKind === "user");
      const browserTarget = browserEnabled ? await currentBrowserTarget() : undefined;
      if (epoch !== acceptanceEpoch) return "blocked";
      const branch = activeBranch;
      const branched = branch !== null;
      const effectiveContextOverride: TurnContextOverride | undefined = branch
        ? {
            context: branch.context,
            contextKey: branch.contextKey,
            contextMismatched: branch.contextMismatched
          }
        : queued ? { context: queued.context, contextKey: snapshot.contextKey, contextMismatched: false }
        : sendOptions.overrideContext;
      const inputSnapshot = deps.input.value;
      const overrideImages = queued?.images ?? sendOptions.overrideImages;
      const hasOverrideImages = Array.isArray(overrideImages);
      const imageSnapshot = branched
        ? []
        : hasOverrideImages
          ? overrideImages.map((img) => ({ ...img }))
          : preserveInputDraft
            ? []
            : (retryDraft ? retryDraft.images : (deps.getInputImages?.() ?? []));
      const attachmentSnapshot = edit ? edit.original.attachments ?? []
        : queued ? queued.attachments
        : branched || preserveInputDraft || hasOverrideImages ? []
        : retryDraft ? retryDraft.attachments : deps.getInputAttachments?.() ?? [];
      if (!videoContextRemoved && branch?.contextMismatched) {
        const confirmBranchContext = deps.confirmRegenerationContext || ((message: string) => confirmDialog({
          message,
          confirmText: "继续生成"
        }));
        const confirmed = await Promise.resolve(confirmBranchContext(
          "当前页面与原消息的视频或分P不一致。继续生成将使用原消息的上下文，是否继续？"
        ));
        if (epoch !== acceptanceEpoch || !confirmed) {
          return "blocked";
        }
      }
      const outcome = effectiveContextOverride?.contextMismatched
        ? { pass: true as const }
        : await deps.ensureCurrentContextForSend(biliVideos.length > 0);
      if (epoch !== acceptanceEpoch) {
        return "blocked";
      }
      if (!outcome.pass) {
        return "blocked";
      }
      const general = isGeneralChat() ? chatSession : undefined;
      if (isGeneralChat() && (!general || general.sessionId !== chatSessionState.currentConversationId)) {
        deps.ui.inputNotice.show("通用对话正在连接，请稍后重试", 4000);
        return "blocked";
      }
      const queuedTarget = queued?.browserTarget ? await queued.browserTarget : undefined;
      if (epoch !== acceptanceEpoch) return "blocked";
      const sourcesChanged = () => queued && (
        snapshot.pageSelection !== getPageSelection() ||
        queuedTarget?.tabId !== browserTarget?.tabId || queuedTarget?.url !== browserTarget?.url
      );
      const page = !sourcesChanged() ? await prepareSharedPages(Boolean(browserEnabled), biliVideos) : undefined;
      if (sourcesChanged()) {
        deps.ui.inputNotice.show("排队期间共享网页或操作目标发生变化，请切回原网页后继续发送，或删除待发消息重新提问。", 6000);
        return "blocked";
      }
      if (page === null || epoch !== acceptanceEpoch) return "blocked";
      if (queued && (!deps.store.isCurrent(queued.conversationId) || queued.segmentId !== segment() ||
          snapshot.contextKey !== chatSessionState.currentContextKey)) {
        deps.ui.inputNotice.show("待发送消息所属的对话或视频已变化，请回到原对话继续发送。", 5000);
        return "blocked";
      }
      if (edit && !editIsCurrent(edit)) {
        deps.ui.inputNotice.show("原对话已更新，请重新选择消息编辑。", 5000);
        return "blocked";
      }
      if (!queued) snapshot.contextKey = chatSessionState.currentContextKey;
      const currentMeta = chatSessionState.currentConversationMeta;
      if (!branched && !effectiveContextOverride && !currentMeta?.pinnedContext && currentMeta?.contextKey && currentMeta.contextKey !== chatSessionState.currentContextKey) {
        clearConversationIdentity();
      }

      const effectiveSlashSkill = branched ? undefined : sendOptions.slashSkill;
      const effectiveUserInput = branched ? "" : String(sendOptions.userInput ?? "");
      const effectiveQuote = branched ? undefined : sendOptions.quote;
      const effectiveOutgoingPrompt = sendOptions.outgoingPrompt ?? text;
      const effectiveForceWebSearch = Boolean(sendOptions.forceWebSearch);
      const effectiveClearSummaryAnchorOnCommit = Boolean(sendOptions.clearSummaryAnchorOnCommit);
      const webSearchEnabled = snapshot.webSearchEnabled;
      const nowTurnMs = Date.now();
      const panelLink = general ? generalPanel() : undefined;
      const isMainGeneralStream = Boolean(general && isGeneralMainStreamId(general.sessionId));
      const generalPageAnchor = isMainGeneralStream ? getGeneralPrimaryPageAnchor() : undefined;
      let generalSegmentId: string | undefined;
      let generalSegmentBoundary: GeneralSegmentBoundary | undefined;
      let generalActiveHistory: ChatSessionMessage[] | undefined;
      const focusedSegmentId = isMainGeneralStream ? queued?.segmentId || deps.generalStreamView?.selectedId : null;
      if (isMainGeneralStream && edit) {
        generalSegmentId = getMessageSegmentId(edit.original);
        generalSegmentBoundary = edit.original.segmentBoundary;
        generalActiveHistory = extractSegmentMessages(edit.kept, generalSegmentId);
      } else if (isMainGeneralStream && focusedSegmentId && !branched) {
        generalSegmentId = focusedSegmentId;
        generalActiveHistory = snapshotGeneralSegment(focusedSegmentId);
      } else if (isMainGeneralStream && !branched) {
        const currentSegId = panelLink?.activeSegmentId || findLatestSegmentId(chatSessionState.chatHistory);
        const currentSegMessages = snapshotGeneralSegment(currentSegId);
        const forceNewReason = deps.generalStreamView?.pending
          ? "manual"
          : panelLink?.isParallelWindow && currentSegMessages.length === 0
            ? "parallel-window"
            : undefined;
        const decision = resolveGeneralSegmentDecision({
          currentSegmentMessages: currentSegMessages,
          ...(currentSegId ? { activeSegmentId: currentSegId } : {}),
          ...(generalPageAnchor ? { nextPageAnchor: generalPageAnchor } : {}),
          userText: effectiveUserInput || text,
          hasQuote: Boolean(effectiveQuote),
          nowMs: nowTurnMs,
          ...(forceNewReason ? { forceNewReason } : {}),
          createSegmentId: () => `seg_${crypto.randomUUID().slice(0, 12)}`
        });
        generalSegmentId = decision.segmentId;
        generalSegmentBoundary = decision.boundary;
        generalActiveHistory = decision.activeHistory;
      } else if (isMainGeneralStream && branch) {
        const targetMsg = branch.originalHistory[branch.userIndex];
        generalSegmentId = getMessageSegmentId(targetMsg);
      }
      if (!chatSessionState.currentConversationId) ensureConversationId(generateConversationId());
      if (sessionWindowId && chatSession?.sessionId !== chatSessionState.currentConversationId) {
        await bindChatSession(sessionWindowId);
      }
      if (epoch !== acceptanceEpoch) return "blocked";
      const session = chatSession;
      const turnId = await session?.reserve(generalSegmentId);
      if (session && !turnId) return "blocked";
      if (session && turnId) {
        releaseReservation = () => session.release(turnId);
        if (epoch !== acceptanceEpoch || session !== chatSession || !deps.store.isCurrent(session.sessionId)) return "blocked";
      }
      deps.ui.removeCenteredState();
      deps.ui.removeSuggestions();
      if (generalSegmentId && deps.generalStreamView?.beginTurn(generalSegmentId) && !branched) {
        messageArea.clear();
      }
      const prefix = batch.slice(0, -1).map(item => ({
        role: "user" as const,
        content: item.prompt,
        contextKey: snapshot.contextKey,
        ...(generalSegmentId ? { id: crypto.randomUUID(), segmentId: generalSegmentId, createdAt: nowTurnMs } : {})
      }));
      const earlierNodes: HTMLDivElement[] = [];
      let preserveSnapshotNotice = false;
      let userNode: HTMLDivElement | null = null;
      if (!branched) {
        if (edit) {
          const previous = deps.messages.querySelector<HTMLDivElement>(`.chat-msg-user[data-history-index="${edit.replaceFrom}"]`);
          if (previous) messageArea.removeMessagesFrom?.(previous);
        }
        messageArea.clearUncommittedFailedTurns?.();
        for (const message of prefix) {
          const node = messageArea.appendUserMessage(message.content, { source: "live" });
          if (node) earlierNodes.push(node);
        }
        const appendedUserNode = messageArea.appendUserMessage(text, {
          source: "live",
          images: imageSnapshot,
          ...(attachmentSnapshot.length ? { attachments: attachmentSnapshot } : {}),
          ...(effectiveSlashSkill ? { slashSkill: effectiveSlashSkill, userInput: effectiveUserInput } : {}),
          ...(effectiveQuote ? { quote: effectiveQuote } : {})
        });
        userNode = isTagElement(appendedUserNode, "div") ? appendedUserNode : null;
        if (preserveInputDraft) {
        } else if (retryDraft) {
          if (deps.input.value === text || (effectiveSlashSkill && deps.input.value.trim() === effectiveUserInput)) {
            deps.input.value = "";
            if (effectiveSlashSkill) {
              deps.consumeAttachedSlashSkill?.(effectiveSlashSkill.id);
            }
            deps.ui.autosizeInput();
          } else if (effectiveSlashSkill && deps.input.value.trim() === "") {
            deps.consumeAttachedSlashSkill?.(effectiveSlashSkill.id);
            deps.ui.autosizeInput();
          }
          if (effectiveQuote && deps.getInputQuote && deps.takeInputQuote) {
            const currentQuote = deps.getInputQuote();
            if (quotesEqual(currentQuote, effectiveQuote)) {
              deps.takeInputQuote(effectiveQuote);
            }
          }
          if (retryDraft.images.length > 0 && deps.getInputImages && deps.takeInputImages) {
            const currentImages = deps.getInputImages();
            if (imagesEqual(currentImages, retryDraft.images)) {
              deps.takeInputImages(currentImages);
            }
          }
          if (retryDraft.attachments.length > 0 && deps.getInputAttachments && deps.takeInputAttachments) {
            const currentAttachments = deps.getInputAttachments();
            if (textAttachmentsEqual(currentAttachments, retryDraft.attachments)) {
              deps.takeInputAttachments(currentAttachments);
            }
          }
        } else {
          preserveSnapshotNotice = deps.input.value !== inputSnapshot;
          if (!preserveSnapshotNotice) {
            deps.input.value = "";
          }
          if (effectiveSlashSkill) {
            const consumedSkill = deps.consumeAttachedSlashSkill?.(effectiveSlashSkill.id);
            if (consumedSkill === false) {
              preserveSnapshotNotice = true;
            }
          }
          deps.ui.autosizeInput();
        }
      }

      const branchUserMsg = branch ? branch.originalHistory[branch.userIndex] : undefined;
      const images = branch
        ? (branchUserMsg?.role === "user" ? branchUserMsg.images ?? [] : [])
        : hasOverrideImages
          ? imageSnapshot
          : preserveInputDraft
            ? []
            : retryDraft
              ? retryDraft.images
              : deps.takeInputImages?.(imageSnapshot) ?? [];
      const attachments = edit || queued ? attachmentSnapshot : branch
        ? (branch.kind !== "continue-append" && branchUserMsg?.role === "user"
            ? branchUserMsg.attachments ?? []
            : [])
        : hasOverrideImages || preserveInputDraft
          ? []
          : retryDraft
            ? retryDraft.attachments
            : deps.takeInputAttachments?.(attachmentSnapshot) ?? [];
      if (!branch && !retryDraft && !preserveInputDraft && !hasOverrideImages) {
        preserveSnapshotNotice ||=
          (deps.getInputImages?.().length ?? 0) > 0 || (deps.getInputAttachments?.().length ?? 0) > 0;
      }

      if (general && generalSegmentId) {
        if (preserveInputDraft) general.selectSegment(generalSegmentId);
        else general.beginSegment(generalSegmentId);
      }
      setStreamingUiState(true);
      const conversationId = chatSessionState.currentConversationId;
      syncSessionToolApprovalConversation(conversationId);
      queue.publish();
      const current: ActiveTurnState = {
        ...(turnId ? { generalTurnId: turnId } : {}),
        selection: snapshot,
        submitted: batch.slice(),
        supplements: [],
        prefix, earlierNodes,
        assistant: branch?.session.turn ?? messageArea.appendAssistantMessage({ source: "live" }),
        port: null,
        conversationId,
        providerId,
        kind: sendOptions.turnKind ?? "user",
        expectedClipSignature: branch ? "" : String(sendOptions.expectedClipSignature || ""),
        userNode,
        userPrompt: text,
        outgoingPrompt: effectiveOutgoingPrompt,
        biliVideos,
        ...(page?.sources.length ? { webSources: page.sources } : {}),
        slashSkill: effectiveSlashSkill,
        userInput: effectiveUserInput,
        quote: effectiveQuote ? { ...effectiveQuote } : undefined,
        images,
        attachments,
        preserveInputDraft,
        forceWebSearch: effectiveForceWebSearch,
        clearSummaryAnchorOnCommit: effectiveClearSummaryAnchorOnCommit,
        contextOverride: effectiveContextOverride
          ? {
              ...effectiveContextOverride,
              context: effectiveContextOverride.context ? { ...effectiveContextOverride.context } : null
            }
          : undefined,
        contextKey: "",
        ...(session ? { generalMessageId: crypto.randomUUID(), generalCreatedAt: nowTurnMs } : {}),
        ...(edit ? { edit } : {}),
        ...(generalSegmentId ? { generalSegmentId } : {}),
        ...(generalSegmentBoundary ? { generalSegmentBoundary } : {}),
        ...(generalPageAnchor ? { generalPageAnchor } : {}),
        ...(generalActiveHistory !== undefined ? { generalActiveHistory } : {}),
        transcriptMode: undefined,
        danmakuDigest: null,
        wasNativeVideo: false,
        toolMessages: [],
        capturedFrames: [],
        truncatedNotice: "",
        slowNoticeTimer: 0,
        firstTokenReceived: false,
        toolGeneration: 0,
        pendingTools: createTurnToolRequests(),
        pendingApprovalIds: new Set(),
        toolCalls: new Set()
      };
      activeTurnState = current;
      if (generalSegmentId && !branched) {
        deps.generalStreamView?.refresh([...(edit?.kept ?? chatSessionState.chatHistory), ...prefix, userMessageForHistory(current)]);
      }
      armStreamSlowNoticeTimer(current);
      if (preserveSnapshotNotice) {
        deps.ui.messagesNotice.show("已发送原文，保留了后来修改的草稿与图片", 4000);
      }

      const port = session && turnId
        ? await openSessionTurnPort(session, turnId, current, branch)
        : await deps.connectPort();
      releaseReservation = undefined;
      if (current !== activeTurnState) {
        try { port.disconnect(); } catch {}
        return "blocked";
      }
      current.port = port;

      port.onMessage.addListener((msg) => {
        if (activeTurnState !== current || !isChatPortMessage(msg)) return;
        dispatchChatPortMessage(current, msg, port);
      });

      port.onDisconnect.addListener(() => {
        consumeRuntimeLastError();
        if (activeTurnState !== current) return;
        current.port = null;
        lastAckedContextKey = null;
        showAssistantError(current, "对话连接已中断，请重试", { searchStatus: "cancelled" });
      });

      const baseContext = videoContextRemoved
        ? { isVideoContext: false }
        : effectiveContextOverride?.context || chatSessionState.contextData;
      const contextKey = effectiveContextOverride?.contextKey || String(chatSessionState.currentContextKey || "").trim();
      current.contextKey = contextKey;
      const livePageKey = String(chatSessionState.liveContextKey || "").trim();
      const sameLiveVideo = !videoContextRemoved && (!livePageKey || !contextKey || contextKey === livePageKey);
      const contextMismatched = Boolean(effectiveContextOverride?.contextMismatched);
      const liveSnapshot = !queued && !contextMismatched && sameLiveVideo ? chatSessionState.liveContextData : null;
      const isVideoNoteTurn = current.kind === "video-note";
      const context: AiContext = {
        ...baseContext,
        ...(liveSnapshot && liveSnapshot.summaryIncludeComments !== baseContext?.summaryIncludeComments
          ? {
              summaryIncludeComments: liveSnapshot.summaryIncludeComments,
              hotComments: liveSnapshot.hotComments,
              hotCommentsStatus: liveSnapshot.hotCommentsStatus,
              hotCommentsError: liveSnapshot.hotCommentsError,
              hotCommentsDisabled: liveSnapshot.hotCommentsDisabled
            }
          : {}),
        ...(liveSnapshot && liveSnapshot.summaryIncludeDanmaku !== baseContext?.summaryIncludeDanmaku
          ? {
              summaryIncludeDanmaku: liveSnapshot.summaryIncludeDanmaku,
              danmakuDigest: liveSnapshot.danmakuDigest,
              danmakuStatus: liveSnapshot.danmakuStatus,
              danmakuError: liveSnapshot.danmakuError
            }
          : {}),
        suggestQuestions: !general && !isVideoNoteTurn && baseContext?.isVideoContext !== false && deps.shouldSuggestQuestions?.() === true,
        aiSystemPrompt: isVideoNoteTurn ? "" : chatSessionState.aiPrefs.aiSystemPrompt
      };
      const turnSite = normalizeSiteId(
        context.site ?? (context.url ? detectSiteFromUrl(context.url) : undefined)
      );
      const turnCaps = getSiteCapabilities(turnSite);
      if (isVideoNoteTurn && !contextMismatched && sameLiveVideo && deps.ensureCommunitySignals) {
        const needNoteComments =
          turnCaps.supportsHotComments &&
          (!Array.isArray(context.hotComments) ||
            context.hotComments.length === 0 ||
            context.hotCommentsStatus !== "present");
        const needNoteDanmaku =
          turnCaps.supportsDanmaku &&
          (!context.danmakuDigest || context.danmakuStatus !== "present");
        if (needNoteComments || needNoteDanmaku) {
          const signals = await deps
            .ensureCommunitySignals({
              site: turnSite,
              ...(context.bvid ? { videoId: String(context.bvid) } : {}),
              ...(context.cid ? { cid: String(context.cid) } : {}),
              ...(typeof context.videoDuration === "number" && context.videoDuration > 0
                ? { durationSeconds: context.videoDuration }
                : {}),
              ...(context.authorMid ? { authorMid: String(context.authorMid) } : {}),
              includeComments: needNoteComments,
              includeDanmaku: needNoteDanmaku
            })
            .catch(() => null);
          if (current !== activeTurnState) return "blocked";
          if (signals?.hotComments) {
            context.hotComments = signals.hotComments.comments;
            context.hotCommentsStatus = signals.hotComments.status;
            context.hotCommentsError = signals.hotComments.error || "";
            context.hotCommentsDisabled = signals.hotComments.disabled === true;
          }
          if (signals?.danmaku) {
            context.danmakuDigest = signals.danmaku.digest;
            context.danmakuStatus = signals.danmaku.status;
            context.danmakuError = signals.danmaku.error || "";
          }
        }
      }
      current.danmakuDigest =
        isVideoNoteTurn || context.summaryIncludeDanmaku === true
          ? compactDanmakuDigest(context.danmakuDigest)
          : null;
      const includeCommentsNotice =
        turnCaps.supportsHotComments && (isVideoNoteTurn || context.summaryIncludeComments === true);
      const includeDanmakuNotice =
        turnCaps.supportsDanmaku && (isVideoNoteTurn || context.summaryIncludeDanmaku === true);
      const communityNotices: string[] = [];
      if (includeCommentsNotice) {
        const commentsIssueNotice = formatHotCommentsIssueNotice({
          ...(context.hotCommentsStatus !== undefined ? { status: context.hotCommentsStatus } : {}),
          ...(context.hotCommentsError ? { error: context.hotCommentsError } : {}),
          ...(context.hotCommentsDisabled === true ? { disabled: true } : {}),
          includeComments: true
        });
        if (commentsIssueNotice) {
          communityNotices.push(commentsIssueNotice);
        }
      }
      if (includeDanmakuNotice) {
        const danmakuIssueNotice = formatDanmakuIssueNotice({
          digest: context.danmakuDigest,
          ...(context.danmakuStatus !== undefined ? { status: context.danmakuStatus } : {}),
          ...(context.danmakuError ? { error: context.danmakuError } : {}),
          includeDanmaku: true
        });
        if (danmakuIssueNotice) {
          communityNotices.push(danmakuIssueNotice);
        }
      }
      if (communityNotices.length > 0) {
        deps.ui.messagesNotice.show(communityNotices.join("；"), 6000);
      }
      const subtitleCount = Array.isArray(context.subtitleBody) ? context.subtitleBody.length : 0;
      const rawNativeVideo =
        !contextMismatched && sameLiveVideo ? snapshot.nativeVideo : null;
      const nativeVideo: NativeVideoContextPayload | undefined =
        rawNativeVideo?.enabled && rawNativeVideo.videoUrl ? rawNativeVideo : undefined;
      const wasNativeVideoTurn = Boolean(nativeVideo);
      current.wasNativeVideo = wasNativeVideoTurn;
      if (wasNativeVideoTurn) {
        delete context.subtitleBody;
      } else {
        if (subtitleCount > 0) {
          current.assistant.setSubtitleContextCount?.(subtitleCount);
        }
        if (contextKey && lastAckedContextKey === contextKey) {
          delete context.subtitleBody;
        }
      }
      const rawPlaybackCursor = general || videoContextRemoved ? undefined :
        queued ? queued.cursor : !contextMismatched && sameLiveVideo ? deps.getPlaybackCursorSeconds?.() : undefined;
      const playbackCursorSeconds =
        typeof rawPlaybackCursor === "number" && Number.isFinite(rawPlaybackCursor) && rawPlaybackCursor >= 0
          ? rawPlaybackCursor
          : undefined;
      const videoFrameToolEnabled =
        !general &&
        !wasNativeVideoTurn &&
        !contextMismatched &&
        sameLiveVideo &&
        await deps.canUseVideoFrameTool?.() === true;
      const playerControlToolEnabled = Boolean(
        context.isVideoContext !== false &&
          !branch?.contextMismatched &&
          sameLiveVideo &&
          deps.executePlayerControl &&
          (deps.canUsePlayerControlTool?.() ?? true)
      );
      if (current !== activeTurnState) return "blocked";

      const persistedTranscriptMode =
        chatSessionState.currentConversationMeta?.id === current.conversationId
          ? chatSessionState.currentConversationMeta?.transcriptMode
          : undefined;
      const requestedTranscriptMode: ChatTranscriptMode | undefined =
        sendOptions.transcriptMode ??
        (lastResolvedTranscriptMode && lastResolvedTranscriptMode.conversationId === current.conversationId
          ? lastResolvedTranscriptMode.mode
          : persistedTranscriptMode);
      current.transcriptMode = requestedTranscriptMode;

      const baseHistory = branch ? buildBranchRequestHistory(branch) : current.generalActiveHistory ?? edit?.kept ?? chatSessionState.chatHistory;
      const requestHistory = branch && current.generalSegmentId
        ? extractSegmentMessages(baseHistory, current.generalSegmentId)
        : !branch && prefix.length ? [...baseHistory, ...prefix] : baseHistory;
      const rawAnchor = chatSessionState.currentConversationMeta?.id === current.conversationId
        ? chatSessionState.currentConversationMeta.summaryAnchor
        : undefined;
      const branchMutationIndex = branch
        ? (branch.kind === "continue-append" ? branch.historyIndex : branch.userIndex)
        : Number.POSITIVE_INFINITY;
      const effectiveSummaryAnchor =
        rawAnchor &&
        !current.clearSummaryAnchorOnCommit &&
        !isMainGeneralStream &&
        !shouldInvalidateSummaryAnchor(rawAnchor, branchMutationIndex, requestHistory) &&
        isSummaryAnchorValidForMessages(requestHistory, rawAnchor)
          ? rawAnchor
          : undefined;

      const links = page?.links ?? biliVideos;
      const sessionApprovedTools = getSessionApprovedTools(current.conversationId);
      const mcpSelection = current.kind === "user" ? snapshot.mcpSelection : null;
      const noteExportTarget = deps.getNoteExportTarget?.();
      const noteDownloadSubdir = deps.getNoteDownloadSubdir?.();

      port.postMessage({
        action: "chat",
        supportsSteering: !branch && current.kind === "user",
        providerId,
        model: selectedModel,
        conversationId: chatSessionState.currentConversationId,
        ...(current.generalSegmentId ? { activeSegmentId: current.generalSegmentId } : {}),
        ...(current.kind === "user" ? { generalUserText: effectiveSlashSkill ? effectiveUserInput : text } : {}),
        thinkingLevel: snapshot.thinkingLevel,
        turnKind: current.kind,
        ...(links.length ? { biliVideos: links } : {}),
        ...(page?.excludedBiliArticles ? { excludedBiliArticles: page.excludedBiliArticles } : {}),
        ...(!videoContextRemoved && requestedTranscriptMode ? { transcriptMode: requestedTranscriptMode } : {}),
        ...(effectiveSummaryAnchor ? { summaryAnchor: effectiveSummaryAnchor } : {}),
        webSearchEnabled,
        ...(videoFrameToolEnabled ? { videoFrameToolEnabled: true } : {}),
        ...(playerControlToolEnabled ? { playerControlToolEnabled: true } : {}),
        ...(nativeVideo ? { nativeVideo } : {}),
        ...(!general && !videoContextRemoved && interactionAnchor ? { interactionAnchor } : {}),
        ...(playbackCursorSeconds !== undefined ? { playbackCursorSeconds } : {}),
        ...(sessionApprovedTools.length > 0 ? { sessionApprovedTools } : {}),
        ...(browserEnabled && deps.browserControl?.enabled() ? {
          browserScope: buildBrowserScope(
            general || (!contextMismatched && sameLiveVideo) ? browserTarget : undefined,
            page?.targets ?? [], page?.sources.length ?? 0, effectiveUserInput || text, requestHistory
          )
        } : {}),
        ...(mcpSelection?.enabled ? { mcpSelection } : {}),
        ...(noteExportTarget !== undefined ? { noteExportTarget } : {}),
        ...(noteDownloadSubdir ? { noteDownloadSubdir } : {}),
        context,
        contextKey: videoContextRemoved ? "" : contextKey,
        ...(videoContextRemoved ? { videoContextRemoved: true } : {}),
        prompt: page?.prompt ? page.prompt + "\n\n" + (current.outgoingPrompt || text) : current.outgoingPrompt || text,
        ...(images.length ? { images } : {}),
        ...(attachments.length ? { attachments } : {}),
        history: requestHistory
      });

      flushDeferredTurnStop();
    } catch (err) {
      if (epoch !== acceptanceEpoch) {
        return "blocked";
      }
      logError("[chat-runtime] runAcceptance 失败：", err);
      if (activeTurnState) {
        showAssistantError(activeTurnState, err);
      } else {
        resetStreamState();
        setStreamingUiState(false);
      }
      resolveTurnSettles();
      return "accepted";
    } finally {
      releaseReservation?.();
    }
    return "accepted";
  }

  function userMessageForHistory(current: ActiveTurnState): ChatSessionUserMessage {
    return {
      ...(current.generalMessageId ? { id: current.generalMessageId } : {}),
      role: "user",
      content: current.userPrompt,
      ...(current.generalSegmentId ? { segmentId: current.generalSegmentId } : {}),
      ...(current.generalCreatedAt ? { createdAt: current.generalCreatedAt } : {}),
      ...(current.generalSegmentBoundary ? { segmentBoundary: current.generalSegmentBoundary } : {}),
      ...(current.generalPageAnchor ? { pageAnchor: current.generalPageAnchor } : {}),
      ...(current.slashSkill ? { slashSkill: current.slashSkill, userInput: current.userInput } : {}),
      ...(current.quote ? { quote: { ...current.quote } } : {}),
      ...(current.images.length ? { images: current.images } : {}),
      ...(current.attachments.length ? { attachments: current.attachments } : {}),
      ...(current.webSources ? { webSources: current.webSources } : {}),
      ...(current.contextKey ? { contextKey: current.contextKey } : {})
    };
  }

  function openSessionTurnPort(
    session: ReturnType<typeof createChatSession>, turnId: string, current: ActiveTurnState, branch: ActiveBranch | null
  ): Promise<ChatRuntimePort> {
    current.contextKey = chatSessionState.currentContextKey;
    if (!branch) {
      const questions = [...current.prefix, userMessageForHistory(current)]
        .filter((item): item is ChatSessionUserMessage => item.role === "user");
      const edit = current.edit;
      return session.turnPort(turnId, {
        questions, initialRaw: "", initialThinking: "",
        ...(edit?.original.id ? { replaceFrom: edit.replaceFrom, replaceMessageId: edit.original.id } : {})
      }, () => [...(edit?.kept ?? chatSessionState.chatHistory), ...questions], current.clearSummaryAnchorOnCommit);
    }
    const history = branch.originalHistory.slice(0, getBranchSliceEnd(branch));
    const question = updateBranchSources(current, branch, history);
    const answer = branch.originalHistory[branch.historyIndex];
    const initialThinking = branch.kind !== "regenerate" && answer?.role === "assistant" ? answer.thinking ?? "" : "";
    const mutationIndex = branch.kind === "continue-append" ? branch.historyIndex : branch.userIndex;
    const clearAnchor = shouldInvalidateSummaryAnchor(chatSessionState.currentConversationMeta?.summaryAnchor, mutationIndex, history);
    return session.turnPort(turnId, {
      questions: [question],
      initialRaw: branch.initialRaw,
      initialThinking,
      replaceFrom: branch.userIndex,
      ...(question.id ? { replaceMessageId: question.id } : {})
    }, () => history, clearAnchor);
  }

  function updateBranchSources(
    current: ActiveTurnState, branch: ActiveBranch, history: ChatSessionMessage[]
  ): ChatSessionUserMessage {
    const question = history[branch.userIndex];
    if (!question || question.role !== "user") throw new Error("找不到原问题，请重新打开该对话");
    const updated = { ...question };
    if (current.webSources) updated.webSources = current.webSources;
    else delete updated.webSources;
    history[branch.userIndex] = updated;
    return updated;
  }

  function endStream(current: ActiveTurnState, renderStep: (turn: ChatAssistantTurn) => boolean | void): void {
    const committed = renderStep(current.assistant);
    if (committed || activeBranch) deps.ui.resetSuggestions?.();
    releaseTurn(current);
    setStreamingUiState(false);
    if (!deps.input.inert && !deps.input.closest("[inert]") &&
        !deps.input.ownerDocument.activeElement?.closest(".chat-follow-ups")) {
      deps.input.focus({ preventScroll: true });
    }
    scrollToBottom();
    resolveTurnSettles();
  }

  function getActiveAssistantHistoryIndex(current: ActiveTurnState): number {
    const baseIndex = activeBranch
      ? getBranchSliceEnd(activeBranch)
      : (current.edit?.kept ?? chatSessionState.chatHistory).length + current.prefix.length + 1;
    return baseIndex + current.toolMessages.length;
  }

  function commitAssistantTurn(
    current: ActiveTurnState,
    raw: string,
    opts: { thinking?: string; stopped?: boolean; questions?: string[] } = {}
  ): boolean {
    const thinkingText = typeof opts.thinking === "string" && opts.thinking.trim() ? opts.thinking : undefined;
    const hasContent = Boolean(raw && raw.trim());
    const hasThinking = Boolean(
      thinkingText ||
      current.toolMessages.some((m) => m.role === "assistant" && typeof m.thinking === "string" && m.thinking.trim())
    );
    const isStopped = Boolean(opts.stopped);

    const assistantMsg: ChatSessionMessage = {
      role: "assistant",
      ...(current.generalTurnId || /biliscript-quiz/i.test(raw) ? { id: current.generalTurnId ?? crypto.randomUUID() } : {}),
      ...(current.generalSegmentId ? { segmentId: current.generalSegmentId, createdAt: Date.now() } : {}),
      content: raw || ""
    };
    if (thinkingText !== undefined) {
      assistantMsg.thinking = thinkingText;
    }
    const processElapsedMs = current.assistant.getElapsedMs?.();
    if (processElapsedMs !== undefined) {
      assistantMsg.processElapsedMs = processElapsedMs;
    }
    if (isStopped) {
      assistantMsg.stopped = true;
    }
    if (opts.questions?.length) assistantMsg.questions = opts.questions;
    if (current.kind !== "user") {
      assistantMsg.turnKind = current.kind;
    }

    const segId = current.generalSegmentId;
    const stampedTools: ChatSessionMessage[] = segId
      ? current.toolMessages.map(msg => msg.segmentId === segId && msg.createdAt !== undefined
        ? msg : { ...msg, segmentId: segId, createdAt: msg.createdAt ?? Date.now() })
      : current.toolMessages;

    const finalizeCommittedAssistant = (
      committedIndex: number,
      clearSummaryAnchor = false
    ): true => {
      const boundFrames = bindCapturedFramesToMessage(
        assistantMsg,
        current.capturedFrames,
        committedIndex
      );
      const persistOpts: PersistCurrentOptions = {
        ...(current.transcriptMode ? { transcriptMode: current.transcriptMode } : {}),
        ...(clearSummaryAnchor ? { clearSummaryAnchor: true } : {}),
        ...(current.danmakuDigest ? { danmakuDigest: current.danmakuDigest } : {})
      };
      const existingAnchor = clearSummaryAnchor || segId
        ? undefined
        : chatSessionState.currentConversationMeta?.summaryAnchor;
      const compactionSnapshot = !isStopped && current.checkHistory
        ? {
            conversationId: current.conversationId,
            providerId: current.providerId,
            model: current.selection.model,
            ...(segId ? { segmentId: segId } : {}),
            history: segId ? snapshotGeneralSegment(segId) : [...chatSessionState.chatHistory],
            ...(existingAnchor !== undefined ? { summaryAnchor: existingAnchor } : {})
          }
        : null;
      const persistPromise = Promise.resolve(
        current.port?.name === GENERAL_SESSION_PORT
          ? undefined
          : deps.store.persistCurrent(Object.keys(persistOpts).length > 0 ? persistOpts : undefined)
      )
        .then(() => {
          if (compactionSnapshot) {
            void compaction.schedule(compactionSnapshot);
          }
        });
      void persistPromise.catch(() => {});
      if (assistantMsg.id && current.assistant.node) {
        bindQuizProgress(current.assistant.node, current.conversationId, assistantMsg.id, { committed: persistPromise });
      }
      if (segId) deps.generalStreamView?.refresh(chatSessionState.chatHistory);
      deps.onTurnCommitted?.({
        raw: assistantMsg.content,
        historyIndex: committedIndex,
        message: assistantMsg,
        stopped: isStopped,
        capturedFrames: boundFrames,
        turnKind: current.kind,
        ...(current.transcriptMode ? { transcriptMode: current.transcriptMode } : {}),
        ...(current.wasNativeVideo ? { wasNativeVideoTurn: true } : {}),
        expectedClipSignature: current.expectedClipSignature
      });
      return true;
    };

    if (activeBranch) {
      if (!deps.store.isCurrent(current.conversationId)) {
        return false;
      }
      if (isStopped && (!activeBranch.hasNewOutput || (!hasContent && !hasThinking))) {
        return false;
      }
      let history = activeBranch.originalHistory.slice(0, getBranchSliceEnd(activeBranch));
      const question = updateBranchSources(current, activeBranch, history);
      if (segId) history = [...historyBeforeGeneralReplacement(activeBranch.originalHistory, activeBranch.userIndex), question];
      history.push(...stampedTools, assistantMsg);
      const mutationIndex =
        activeBranch.kind === "continue-append" ? activeBranch.historyIndex : activeBranch.userIndex;
      const currentMeta = chatSessionState.currentConversationMeta;
      const shouldClearAnchor = shouldInvalidateSummaryAnchor(
        currentMeta?.summaryAnchor,
        mutationIndex,
        history
      );
      if (shouldClearAnchor && currentMeta) {
        const nextMeta = { ...currentMeta };
        delete nextMeta.summaryAnchor;
        applyConversationIdentity({ meta: nextMeta, history });
      } else {
        applyConversationIdentity({ history });
      }
      return finalizeCommittedAssistant(history.length - 1, shouldClearAnchor);
    }

    if (current.userPrompt && deps.store.isCurrent(current.conversationId)) {
      if (current.edit) {
        if (!editIsCurrent(current.edit) || (isStopped && !hasContent && !hasThinking)) {
          deps.onEditRollbackReplay?.();
          return false;
        }
        const meta = chatSessionState.currentConversationMeta;
        if (current.clearSummaryAnchorOnCommit && meta?.summaryAnchor) {
          const nextMeta = { ...meta };
          delete nextMeta.summaryAnchor;
          applyConversationIdentity({ meta: nextMeta });
        }
        applyConversationIdentity({ history: current.edit.kept });
      }
      const committedUserIndex = chatSessionState.chatHistory.length;
      appendChatHistory(
        ...current.prefix,
        userMessageForHistory(current),
        ...stampedTools,
        assistantMsg
      );
      if (current.userNode) {
        messageArea.markUserMessageCommitted?.(current.userNode, committedUserIndex + current.prefix.length);
      }
      current.earlierNodes.forEach((node, index) => messageArea.markUserMessageCommitted?.(node, committedUserIndex + index));
      for (const { node, message } of current.supplements) {
        if (node) messageArea.markUserMessageCommitted?.(node, chatSessionState.chatHistory.indexOf(message));
      }
      return finalizeCommittedAssistant(
        chatSessionState.chatHistory.length - 1,
        current.clearSummaryAnchorOnCommit
      );
    }
    return true;
  }

  function finalizeAssistant(current: ActiveTurnState, questions: string[]): void {
    endStream(current, (turn) => {
      const raw = turn.finish({
        ...(current.webSources ? { webSources: current.webSources } : {}),
        userPrompt: activeBranch?.userPrompt || current.userPrompt,
        historyIndex: getActiveAssistantHistoryIndex(current)
      });
      const thinking =
        current.toolMessages.length > 0
          ? turn.getSegmentThinking?.()
          : turn.getThinking?.();
      if (current.truncatedNotice) turn.markTruncated(current.truncatedNotice);
      const committed = commitAssistantTurn(current, raw, { questions, ...(thinking !== undefined ? { thinking } : {}) });
      settleActiveBranchSession(committed);
      return committed;
    });
    if (deps.store.isCurrent(current.conversationId)) void queue.drain();
  }

  function showAssistantError(
    current: ActiveTurnState,
    error: unknown,
    opts?: { searchStatus?: "failed" | "cancelled" }
  ): void {
    queue.pause(current.conversationId);
    queue.restore(current.submitted);
    for (const node of current.earlierNodes) node.dataset.uncommittedFailedTurn = "1";
    for (const { node } of current.supplements) {
      if (node) node.dataset.uncommittedFailedTurn = "1";
    }
    const isNewTurn =
      !activeBranch &&
      (Boolean(current.userPrompt) || current.images.length > 0 || current.attachments.length > 0);
    const failedPrompt = current.userPrompt;
    const failedOutgoingPrompt = current.outgoingPrompt;
    const failedSlashSkill = current.slashSkill;
    const failedUserInput = current.userInput;
    const failedQuote = current.quote ? { ...current.quote } : undefined;
    const failedForceWebSearch = current.forceWebSearch;
    const failedTurnKind = current.kind;
    const failedExpectedClipSignature = current.expectedClipSignature;
    const failedClearSummaryAnchor = current.clearSummaryAnchorOnCommit;
    const failedContextOverride = current.contextOverride;
    const failedImages = current.images.map((img) => ({ ...img }));
    const failedAttachments = current.attachments.map((att) => ({ ...att }));
    const restoreDraftOnFail = !current.preserveInputDraft;
    const failedUserNode = current.userNode;
    const failedConversationId = current.conversationId || chatSessionState.currentConversationId;
    const failedContextKey = String(chatSessionState.currentContextKey || "");
    const failedProviderId = current.providerId;
    const wasNativeVideoTurn = current.wasNativeVideo;
    const errorText = readErrorMessage(error, String(error ?? ""));
    const hostPermissionStatus = getHostPermissionGateStatus(error);
    const isSetupError = hostPermissionStatus === null && classifyOverviewSetupError(errorText) !== null;
    const resolvedPermissionOrigin =
      isNewTurn && !isSetupError && hostPermissionStatus === "denied"
        ? resolveProviderOrigin(failedProviderId)
        : null;
    const isPermissionDenied = Boolean(resolvedPermissionOrigin);
    const isNativeVideoRuntimeFailure = wasNativeVideoTurn && !isSetupError && hostPermissionStatus === null;
    const retryTail = () => {
      if (isTurnActive()) return;
      invalidatePermissionRecovery();
      const options: SendTurnOptions = {
        ...(current.edit ? { preserveInputDraft: true, overrideImages: failedImages } : {}),
        ...(failedSlashSkill ? { slashSkill: failedSlashSkill, userInput: failedUserInput } : {}),
        ...(failedQuote ? { quote: { ...failedQuote } } : {}),
        ...(failedOutgoingPrompt ? { outgoingPrompt: failedOutgoingPrompt } : {}),
        ...(failedForceWebSearch ? { forceWebSearch: true } : {}),
        ...(failedTurnKind !== "user" ? { turnKind: failedTurnKind } : {}),
        ...(failedExpectedClipSignature ? { expectedClipSignature: failedExpectedClipSignature } : {}),
        ...(failedContextOverride ? { overrideContext: failedContextOverride } : {}),
        ...(failedClearSummaryAnchor ? { clearSummaryAnchorOnCommit: true } : {})
      };
      const retryDraft = {
        images: failedImages.map(img => ({ ...img })),
        attachments: failedAttachments.map(att => ({ ...att }))
      };
      messageArea.setRegenerationDisabled(true);
      void sendTurnInternal(failedPrompt, {
        options, retryDraft, biliVideos: current.biliVideos, ...(current.edit ? { edit: current.edit } : {})
      }).finally(() => {
        if (!isTurnActive()) messageArea.setRegenerationDisabled(false);
      });
    };
    const retryWithSubtitle = () => {
      if (isTurnActive()) return;
      deps.onDisableNativeVideo?.();
      retryTail();
    };
    let renderedErrorText = "";
    endStream(current, (turn) => {
      const rawMessage = `${errorText}${imageUnsupportedErrorHint(errorText, current.images)}`;
      const displayMessage = isNativeVideoRuntimeFailure
        ? formatNativeVideoRuntimeError(error, { allowSubtitleRetryAction: isNewTurn })
        : `错误：${rawMessage}`;
      renderedErrorText = displayMessage;
      const onRetry = !current.submitted.length && isNewTurn && !isSetupError && !isPermissionDenied
        ? retryTail
        : undefined;
      const onRetryWithSubtitle = !current.submitted.length && isNewTurn && isNativeVideoRuntimeFailure
        ? retryWithSubtitle
        : undefined;
      const onGrantPermission = isPermissionDenied ? grantTailPermission : undefined;
      turn.fail(displayMessage, {
        ...(onRetry ? { onRetry } : {}),
        ...(onRetryWithSubtitle ? { onRetryWithSubtitle } : {}),
        ...(onGrantPermission ? { onGrantPermission, grantingPermission: false } : {}),
        ...(opts?.searchStatus ? { searchStatus: opts.searchStatus } : {})
      });
      if (current.edit && editIsCurrent(current.edit)) {
        deps.onEditRollbackReplay?.();
        if (failedUserNode) deps.messages.append(failedUserNode);
        if (turn.node) deps.messages.append(turn.node);
      }
      if (wasNativeVideoTurn && turn.node) {
        turn.node.dataset.nativeVideoTurn = "1";
      }
      if (isNewTurn) {
        if (failedUserNode) {
          failedUserNode.dataset.uncommittedFailedTurn = "1";
        }
        if (turn.node) {
          turn.node.dataset.uncommittedFailedTurn = "1";
        }
        if (restoreDraftOnFail) {
          deps.ui.onTurnFailedRestoreDraft?.({
            text: failedSlashSkill ? failedUserInput : failedPrompt,
            images: failedImages,
            ...(failedAttachments.length ? { attachments: failedAttachments } : {}),
            isSetupError,
            ...(wasNativeVideoTurn ? { wasNativeVideoTurn: true } : {}),
            ...(current.edit ? { preserveInputDraft: true, overrideImages: failedImages } : {}),
        ...(failedSlashSkill ? { slashSkill: failedSlashSkill, userInput: failedUserInput } : {}),
            ...(failedQuote ? { quote: failedQuote } : {})
          });
        }
      }
      if (activeBranch) {
        const prefix = activeBranch.kind === "regenerate" ? "重新生成失败" : "继续生成失败";
        const branchNotice = isNativeVideoRuntimeFailure
          ? displayMessage
          : `${prefix}：${rawMessage}`;
        deps.ui.messagesNotice.show(branchNotice, 4000);
      }
    });
    if (isPermissionDenied && resolvedPermissionOrigin && current.assistant.node) {
      permissionReadyTurnNode = null;
      permissionRecovery.arm(resolvedPermissionOrigin, {
        turn: current.assistant,
        node: current.assistant.node,
        conversationId: failedConversationId,
        contextKey: failedContextKey,
        errorText: renderedErrorText,
        retry: retryTail
      });
    } else {
      invalidatePermissionRecovery();
    }
  }

  function handleAssistantStopped(current: ActiveTurnState, reason: string): void {
    queue.pause(current.conversationId);
    endStream(current, (turn) => {
      const { raw } = turn.stop(reason, {
        ...(current.webSources ? { webSources: current.webSources } : {}),
        userPrompt: activeBranch?.userPrompt || current.userPrompt,
        historyIndex: getActiveAssistantHistoryIndex(current)
      });
      const thinking =
        current.toolMessages.length > 0
          ? turn.getSegmentThinking?.()
          : turn.getThinking?.();
      const committed = commitAssistantTurn(current, raw, {
        ...(thinking !== undefined ? { thinking } : {}),
        stopped: true
      });
      settleActiveBranchSession(committed);
      return committed;
    });
  }

  function stopActiveStream(): void {
    if (!isTurnActive()) {
      return;
    }
    setStreamingUiState(true, { stopping: true });
    requestTurnStop();
  }

  function stopStreamNow(): void {
    const current = activeTurnState;
    if (!current?.port) {
      return;
    }
    current.pendingApprovalIds.clear();
    current.assistant.cancelToolApproval?.();
    setStreamingUiState(true, { stopping: true });
    try {
      current.port.postMessage({ action: "stop" });
      armStopWatchdog("stop");
    } catch {
      resetStreamState();
      setStreamingUiState(false);
    }
  }

  function clearStreamSlowNoticeTimer(current: ActiveTurnState): void {
    if (current.slowNoticeTimer) {
      window.clearTimeout(current.slowNoticeTimer);
      current.slowNoticeTimer = 0;
    }
  }

  function armStreamSlowNoticeTimer(current: ActiveTurnState): void {
    clearStreamSlowNoticeTimer(current);
    current.slowNoticeTimer = window.setTimeout(() => {
      if (
        activeTurnState !== current ||
        !current.port ||
        current.firstTokenReceived ||
        current.toolCalls.size > 0 ||
        current.pendingApprovalIds.size > 0
      ) {
        return;
      }
      current.assistant.setStatusNotice?.(STREAM_SLOW_NOTICE_TEXT);
      scrollToBottom(false, { smoothFollow: true });
    }, STREAM_SLOW_NOTICE_MS);
  }

  function handleFirstStreamToken(current: ActiveTurnState): void {
    if (current.firstTokenReceived) {
      return;
    }
    current.firstTokenReceived = true;
    clearStreamRuntimeState(current);
  }

  function clearStreamRuntimeState(current: ActiveTurnState): void {
    clearStreamSlowNoticeTimer(current);
    current.assistant.setStatusNotice?.(null);
  }

  function isStreaming(): boolean {
    return Boolean(activeTurnState?.port || chatSession?.isRemote());
  }

  function hasPendingUserPrompt(): boolean {
    return Boolean(activeTurnState?.userPrompt || chatSession?.isRemote());
  }

  function stopSpeech(): void {
    speech.stop();
  }

  function closeImageViewer(opts?: { restoreFocus?: boolean }): void {
    messageArea.closeImageViewer?.(opts);
  }

  function resetStreamState(): void {
    const current = activeTurnState;
    queue.pause();
    if (current) queue.restore(current.submitted);
    acceptanceEpoch += 1;
    cancelScrollFollow();
    invalidatePermissionRecovery();
    userMessageEdit.cancel({ restoreFocus: false });
    speech.stop();
    current?.assistant.discard();
    activeBranch?.session.restore();
    releaseTurn(current);
    lastResolvedTranscriptMode = null;
    sendInFlight = false;
    resolveTurnSettles();
  }

  return {
    bindChatSession,
    unbindChatSession,
    startGeneralNewSegment,
    syncGeneralSegment,
    forgetGeneralSegment,
    canCompactConversation: compaction.canCompactConversation,
    compactConversation: compaction.compactConversation,
    sendTurn,
    sendManualTurn,
    followUps: queue.controls,
    refreshFollowUps: queue.publish,
    stopActiveStream,
    stopSpeech,
    closeImageViewer,
    setAutoScroll,
    scrollToBottom,
    cancelScrollFollow,
    isScrollFollowActive,
    isStreaming,
    isTurnActive,
    settleTurn,
    waitForTurn,
    hasPendingUserPrompt,
    resetStreamState,
    recheckPermission,
    invalidatePermissionRecovery,
    hasPendingPermissionRecovery,
    cancelUserMessageEdit: userMessageEdit.cancel,
    handleUserMessageEditEscape: userMessageEdit.handleEscapeKey,
    getActiveTurnDanmakuDigest: () => activeTurnState?.danmakuDigest ?? null,
    messageArea
  };
}
