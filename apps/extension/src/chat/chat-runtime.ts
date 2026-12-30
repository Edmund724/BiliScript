import { createFollowUpQueue, type PendingMessage, type RequestSelection } from "./follow-ups.js";
import type { ChatFollowUpMode, SendTurnOptions, SendVerdict, TurnContextOverride } from "@biliscript/reader/chat/send-options";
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
  resolveGeneralSegmentDecision
} from "@biliscript/core/ai/general-stream";
import { buildBrowserScope, currentBrowserTarget, type BrowserControl } from "../browser/scope.js";
import {
  getGeneralPrimaryPageAnchor,
  prepareGeneralTurn,
  setGeneralBrowserLocked
} from "../general/composer.js";
import { generalPanel } from "../general/panel-link.js";
import { createGeneralSession } from "../general/session.js";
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
export const STREAM_SLOW_NOTICE_TAG = "stream-slow";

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
  persistCurrent(opts?: {
    transcriptMode?: ChatTranscriptMode;
    clearSummaryAnchor?: boolean;
    danmakuDigest?: DanmakuDigest | null;
  }): Promise<void>;
}

export interface ChatRuntimeUi {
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
  conversationId?: string;
  persistPromise?: Promise<void>;
}

export interface FailedChatTurnInfo {
  error: string;
  expectedClipSignature: string;
  turnKind: ChatTurnKind;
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
  onTurnFailed?: (info: FailedChatTurnInfo) => void;
  expandSlashSkill?: (skill: SlashSkillMeta, userInput: string) => ExpandedSlashSkillTurn;
  getAvailableSlashSkills?: () => SlashSkillDefinition[];
  consumeAttachedSlashSkill?: (expectedSkillId: string) => boolean;
  browserControl?: BrowserControl;
  getMcpSelection?: () => ChatMcpSelection | null;
  onEditRollbackReplay?: () => void;
  onGeneralHistoryChange?: () => void;
  isSessionClosed?: () => boolean;
  resolveProviderOrigin?: (providerId: string) => string | null;
  resolveCurrentProviderOrigin?: () => Promise<string | null | undefined> | string | null | undefined;
  requestHostPermissions?: (origins: string[]) => Promise<ProviderOriginsProxyResult>;
  checkHostPermission?: (origin: string) => Promise<HostPermissionResult>;
  getActiveDocument?: () => Document | null;
  onActiveDocumentChange?: (listener: () => void) => () => void;
  onSettingsClosed?: (listener: () => void) => () => void;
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
    selection: RequestSelection;
    submitted: PendingMessage[];
    prefix: ChatSessionMessage[];
    earlierNodes: HTMLDivElement[];
    supplements: Array<{ message: ChatSessionMessage; node: HTMLDivElement }>;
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
    generalSegmentId?: string;
    generalSegmentBoundary?: GeneralSegmentBoundary;
    generalPageAnchor?: GeneralPageAnchor;
    generalCreatedAt?: number;
    generalActiveHistory?: ChatSessionMessage[];
    transcriptMode: ChatTranscriptMode | undefined;
    danmakuDigest: DanmakuDigest | null;
    wasNativeVideo: boolean;
    notified: boolean;
    toolMessages: ChatSessionMessage[];
    capturedFrames: NoteKeyframeCandidate[];
    truncatedNotice: string;
    checkHistory?: boolean;
    slowNoticeTimer: number;
    firstTokenReceived: boolean;
    toolGeneration: number;
    pendingVideoFrames: Map<string, AbortController>;
    pendingPlayerControls: Map<string, AbortController>;
    pendingNoteTools: Map<string, AbortController>;
    pendingHotComments: Map<string, AbortController>;
    pendingApprovalIds: Set<string>;
    toolCalls: Set<string>;
  }

  type TurnSubmission = { options: SendTurnOptions; biliVideos?: string[] } & (
    | { batch?: PendingMessage[]; retryDraft?: never }
    | { batch?: never; retryDraft: Pick<ActiveTurnState, "images" | "attachments"> }
  );

  let activeTurnState: ActiveTurnState | null = null;
  let generalSession: ReturnType<typeof createGeneralSession> | undefined;
  let pendingManualGeneralSegment = false;
  deps.browserControl?.listen(enabled => {
    setGeneralBrowserLocked(enabled);
    if (generalSession) generalSession.setBrowser(enabled);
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

  const queue = createFollowUpQueue({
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
      mcpSelection: deps.getMcpSelection?.() ?? null,
      nativeVideo: isGeneralChat() ? null : deps.getNativeVideoPayload?.() ?? null,
      contextKey: chatSessionState.currentContextKey
    };
  }

  async function sendManualTurn(text: string, options: SendTurnOptions = {}, reverse = false): Promise<SendVerdict> {
    const input = options.followUpEdit?.text ?? (options.slashSkill ? options.userInput ?? "" : text);
    if (!isTurnActive()) return sendTurn(text, options, { text: input });
    if (isGeneralChat()) {
      deps.ui.inputNotice.show("当前回复尚未完成，草稿已保留。请等回复完成或停止生成后再发送。", 4000);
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
      conversationId, selection: snapshot, options, detail,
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
    if (generalSession?.isRemote()) {
      generalSession.stopRemote();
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

  function settleTurn(): Promise<void> {
    if (!isTurnActive()) {
      return Promise.resolve();
    }
    const settledPromise = new Promise<void>((resolveSettle) => {
      pendingSettles.push(resolveSettle);
    });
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
        { role: "assistant", content: branch.initialRaw }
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
      if (generalSession) deps.onEditRollbackReplay?.();
    } else {
      activeBranch.session.restore();
    }
  }
  function releaseTurn(current: ActiveTurnState | null): void {
    activeTurnState = null;
    activeBranch = null;
    if (!current) return;
    clearStreamRuntimeState(current);
    for (const pending of [
      current.pendingVideoFrames,
      current.pendingPlayerControls,
      current.pendingNoteTools,
      current.pendingHotComments
    ]) {
      for (const controller of pending.values()) controller.abort();
      pending.clear();
    }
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

  function unbindGeneralSession(): void {
    if (!generalSession) return;
    generalSession.dispose();
    generalSession = undefined;
    if (isTurnActive()) resetStreamState();
  }

  async function bindGeneralSession(windowId: number): Promise<void> {
    const sessionId = chatSessionState.currentConversationId;
    if (!sessionId || !isGeneralChat()) {
      unbindGeneralSession();
      return;
    }
    if (generalSession?.sessionId !== sessionId || generalSession.windowId !== windowId) {
      unbindGeneralSession();
      generalSession = createGeneralSession({
        sessionId,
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
        onHistoryChange: () => deps.onGeneralHistoryChange?.()
      });
    }
    await generalSession.bind();
  }

  function startGeneralNewSegment(): void {
    if (!isGeneralChat()) return;
    const panel = generalPanel();
    if (panel?.isReadOnlyArchive) {
      panel.open();
      return;
    }
    pendingManualGeneralSegment = true;
    const nextSegId = `seg_${crypto.randomUUID().slice(0, 12)}`;
    panel?.segmentChanged(nextSegId, false);
    deps.ui.messagesNotice.show("已新起一段，下一条提问将使用独立上下文", 3000);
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
        const batch = !activeBranch && current.kind === "user" && deps.store.isCurrent(current.conversationId)
          ? queue.steers(current.selection) : [];
        port.postMessage({ action: "steer-result", requestId: msg.requestId, prompts: batch.map(item => item.prompt) });
        if (batch.length) {
          queue.consume(batch);
          current.submitted.push(...batch);
          for (const item of batch) {
            const message: ChatSessionMessage = { role: "user", content: item.prompt, contextKey: current.contextKey };
            current.toolMessages.push(message);
            const node = messageArea.appendUserMessage(item.prompt, { source: "live" });
            if (node) {
              current.assistant.node?.before(node);
              current.supplements.push({ node, message });
            }
          }
        }
        return;
      }
      case "video-frame-cancel": {
        const controller = current.pendingVideoFrames.get(msg.requestId);
        current.pendingVideoFrames.delete(msg.requestId);
        controller?.abort();
        return;
      }
      case "note-tool-cancel": {
        const controller = current.pendingNoteTools.get(msg.requestId);
        current.pendingNoteTools.delete(msg.requestId);
        controller?.abort();
        return;
      }
      case "community-fetch-cancel": {
        const controller = current.pendingHotComments.get(msg.requestId);
        current.pendingHotComments.delete(msg.requestId);
        controller?.abort();
        return;
      }
      case "community-fetch-request": {
        const controller = new AbortController();
        current.pendingHotComments.get(msg.requestId)?.abort();
        current.pendingHotComments.set(msg.requestId, controller);
        void (async () => {
          try {
            if (!deps.ensureCommunitySignals) {
              throw new Error("当前页面不支持按需拉取社区内容");
            }
            const isDanmaku = msg.kind === "danmaku";
            const signals = await deps.ensureCommunitySignals({
              site: isDanmaku ? "bilibili" : "youtube",
              ...(msg.videoId ? { videoId: msg.videoId } : {}),
              ...(msg.cid ? { cid: msg.cid } : {}),
              ...(msg.durationSeconds !== undefined ? { durationSeconds: msg.durationSeconds } : {}),
              ...(msg.authorMid ? { authorMid: msg.authorMid } : {}),
              ...(msg.limit !== undefined ? { limit: msg.limit } : {}),
              includeComments: !isDanmaku,
              includeDanmaku: isDanmaku
            });
            if (
              controller.signal.aborted ||
              current.pendingHotComments.get(msg.requestId) !== controller ||
              activeTurnState !== current
            ) {
              return;
            }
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
          } catch (error) {
            if (controller.signal.aborted || activeTurnState !== current) return;
            try {
              const errMsg = readErrorMessage(error, String(error));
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
            } catch {}
          } finally {
            if (current.pendingHotComments.get(msg.requestId) === controller) {
              current.pendingHotComments.delete(msg.requestId);
            }
          }
        })();
        return;
      }
      case "note-tool-request": {
        const controller = new AbortController();
        current.pendingNoteTools.get(msg.requestId)?.abort();
        current.pendingNoteTools.set(msg.requestId, controller);
        void (async () => {
          try {
            if (!deps.executeNoteTool) {
              throw new Error("当前环境不支持视频笔记工具执行");
            }
            const result = await deps.executeNoteTool(msg, controller.signal);
            if (controller.signal.aborted || current.pendingNoteTools.get(msg.requestId) !== controller) {
              return;
            }
            port.postMessage({
              action: "note-tool-result",
              requestId: msg.requestId,
              ok: result.ok,
              content: result.content,
              ...(result.meta !== undefined ? { meta: result.meta } : {}),
              ...(result.resultCount !== undefined ? { resultCount: result.resultCount } : {}),
              ...(result.error !== undefined ? { error: result.error } : {})
            });
          } catch (error) {
            if (controller.signal.aborted) return;
            try {
              const errMsg = readErrorMessage(error, String(error));
              port.postMessage({
                action: "note-tool-result",
                requestId: msg.requestId,
                ok: false,
                content: `视频笔记操作失败：${errMsg}`,
                error: errMsg
              });
            } catch {
            }
          } finally {
            if (current.pendingNoteTools.get(msg.requestId) === controller) {
              current.pendingNoteTools.delete(msg.requestId);
            }
          }
        })();
        return;
      }
      case "video-frame-request": {
        const controller = new AbortController();
        current.pendingVideoFrames.get(msg.requestId)?.abort();
        current.pendingVideoFrames.set(msg.requestId, controller);
        void (async () => {
          try {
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
            const captureResult = await deps.captureCurrentVideoFrame(captureRequest, controller.signal);
            if (controller.signal.aborted || current.pendingVideoFrames.get(msg.requestId) !== controller) return;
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
          } catch (error) {
            if (controller.signal.aborted) return;
            try {
              port.postMessage({
                action: "video-frame-result",
                requestId: msg.requestId,
                error: readErrorMessage(error, String(error))
              });
            } catch {}
          } finally {
            if (current.pendingVideoFrames.get(msg.requestId) === controller) {
              current.pendingVideoFrames.delete(msg.requestId);
            }
          }
        })();
        return;
      }
      case "player-control-cancel": {
        const controller = current.pendingPlayerControls.get(msg.requestId);
        current.pendingPlayerControls.delete(msg.requestId);
        controller?.abort();
        return;
      }
      case "player-control-request": {
        const controller = new AbortController();
        current.pendingPlayerControls.get(msg.requestId)?.abort();
        current.pendingPlayerControls.set(msg.requestId, controller);
        void (async () => {
          try {
            const result: VideoPlayerControlResult = deps.executePlayerControl
              ? await deps.executePlayerControl(msg.command, controller.signal)
              : { ok: false, action: msg.command.action, error: "当前页面不支持播放器控制" };
            if (
              controller.signal.aborted ||
              current.pendingPlayerControls.get(msg.requestId) !== controller ||
              activeTurnState !== current
            ) {
              return;
            }
            port.postMessage({
              action: "player-control-result",
              requestId: msg.requestId,
              result
            });
          } catch (error) {
            if (controller.signal.aborted || activeTurnState !== current) return;
            try {
              port.postMessage({
                action: "player-control-result",
                requestId: msg.requestId,
                result: {
                  ok: false,
                  action: msg.command.action,
                  error: readErrorMessage(error, String(error))
                }
              });
            } catch {}
          } finally {
            if (current.pendingPlayerControls.get(msg.requestId) === controller) {
              current.pendingPlayerControls.delete(msg.requestId);
            }
          }
        })();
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
        deps.ui.messagesNotice.clear(STREAM_SLOW_NOTICE_TAG);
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
          deps.ui.messagesNotice.clear(STREAM_SLOW_NOTICE_TAG);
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

  async function sendTurn(text: string, options?: SendTurnOptions, manual?: { text: string; batch?: PendingMessage[] }): Promise<SendVerdict> {
    messageArea.setRegenerationDisabled(true);
    try {
      return await sendTurnInternal(text, {
        options: options ?? {},
        ...(manual?.batch ? { batch: manual.batch } : {}),
        ...(manual && (options?.turnKind ?? "user") === "user" ? { biliVideos: biliChatInputs(manual.text) } : {})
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
    const currentMeta = chatSessionState.currentConversationMeta;
    const originalMeta = currentMeta
      ? {
          ...currentMeta,
          ...(currentMeta.summaryAnchor ? { summaryAnchor: { ...currentMeta.summaryAnchor } } : {})
        }
      : null;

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
      originalMeta?.summaryAnchor,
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

    const editEpoch = acceptanceEpoch;
    const isStillSameConversation = (): boolean =>
      editEpoch === acceptanceEpoch &&
      chatSessionState.currentConversationId === initialConversationId;

    if (plan.shouldClearSummaryAnchor && originalMeta) {
      const nextMeta = { ...originalMeta };
      delete nextMeta.summaryAnchor;
      applyConversationIdentity({ meta: nextMeta, history: plan.truncatedHistory });
    } else {
      applyConversationIdentity({ history: plan.truncatedHistory });
    }

    if (plan.truncatedHistory.length > 0) {
      await Promise.resolve(
        deps.store.persistCurrent(plan.shouldClearSummaryAnchor ? { clearSummaryAnchor: true } : undefined)
      ).catch(() => {});
    }

    if (!isStillSameConversation()) {
      return false;
    }

    messageArea.removeMessagesFrom?.(payload.node);

    const verdict = await sendTurn(historyContent, sendOpts, { text: payload.text });
    if (verdict !== "accepted") {
      if (!isStillSameConversation()) {
        return false;
      }
      applyConversationIdentity({
        ...(originalMeta ? { meta: originalMeta } : {}),
        history: originalHistory
      });
      if (originalHistory.length > 0) {
        await Promise.resolve(deps.store.persistCurrent()).catch(() => {});
      }
      if (!isStillSameConversation()) {
        return false;
      }
      deps.onEditRollbackReplay?.();
      return false;
    }

    return true;
  }

  function imagesEqual(a: readonly ImagePart[], b: readonly ImagePart[]): boolean {
    return a.length === b.length && a.every((item, index) => item.mime === b[index]?.mime && item.data === b[index]?.data);
  }

  async function runAcceptance(
    text: string,
    { options: sendOptions, batch = [], retryDraft, biliVideos = [] }: TurnSubmission
  ): Promise<SendVerdict> {
    const queued = batch.at(-1);
    const epoch = acceptanceEpoch;
    const preserveInputDraft = Boolean(sendOptions.preserveInputDraft);
    const interactionAnchor = sendOptions.interactionAnchor;
    let releaseReservation: (() => void) | undefined;
    try {
      deps.ui.hideHistoryPopover();

      const snapshot = queued?.selection ?? selection(Boolean(sendOptions.forceWebSearch));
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
      const attachmentSnapshot = queued ? queued.attachments : branched || preserveInputDraft || hasOverrideImages
        ? []
        : (retryDraft ? retryDraft.attachments : (deps.getInputAttachments?.() ?? []));
      if (branch?.contextMismatched) {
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
      const general = isGeneralChat() ? generalSession : undefined;
      if (isGeneralChat() && generalPanel()?.isReadOnlyArchive) {
        deps.ui.inputNotice.show("该旧通用对话为只读归档，请返回「通用对话」继续提问", 4000);
        return "blocked";
      }
      if (isGeneralChat() && (!general || general.sessionId !== chatSessionState.currentConversationId)) {
        deps.ui.inputNotice.show("通用对话正在连接，请稍后重试", 4000);
        return "blocked";
      }
      const page = general ? await prepareGeneralTurn(Boolean(browserEnabled), biliVideos) : undefined;
      if (page === null || epoch !== acceptanceEpoch) return "blocked";
      const turnId = general ? await general.reserve() : undefined;
      if (general && !turnId) return "blocked";
      if (general && turnId) {
        releaseReservation = () => general.release(turnId);
        if (epoch !== acceptanceEpoch || general !== generalSession || !deps.store.isCurrent(general.sessionId)) return "blocked";
      }
      if (queued && (!deps.store.isCurrent(queued.conversationId) || snapshot.contextKey !== chatSessionState.currentContextKey)) {
        deps.ui.inputNotice.show("待发送消息所属的对话或视频已变化，请回到原对话继续发送。", 5000);
        return "blocked";
      }
      if (!queued) snapshot.contextKey = chatSessionState.currentContextKey;
      const currentMeta = chatSessionState.currentConversationMeta;
      if (!branched && !effectiveContextOverride && !currentMeta?.pinnedContext && currentMeta?.contextKey && currentMeta.contextKey !== chatSessionState.currentContextKey) {
        clearConversationIdentity();
      }

      deps.ui.removeCenteredState();
      deps.ui.removeSuggestions();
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
      if (isMainGeneralStream && !branched) {
        const currentSegId = panelLink?.activeSegmentId || findLatestSegmentId(chatSessionState.chatHistory);
        const currentSegMessages = extractSegmentMessages(chatSessionState.chatHistory, currentSegId);
        const forceNewReason = pendingManualGeneralSegment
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
        pendingManualGeneralSegment = false;
        panelLink?.segmentChanged(decision.segmentId, false);
      } else if (isMainGeneralStream && branch) {
        const targetMsg = branch.originalHistory[branch.userIndex];
        generalSegmentId = getMessageSegmentId(targetMsg);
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
          ...(effectiveQuote ? { quote: effectiveQuote } : {}),
          ...(generalSegmentBoundary ? { segmentBoundary: generalSegmentBoundary } : {})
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
      const attachments = queued ? queued.attachments : branch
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

      setStreamingUiState(true);
      if (!chatSessionState.currentConversationId) {
        ensureConversationId(generateConversationId());
      }
      const conversationId = chatSessionState.currentConversationId;
      syncSessionToolApprovalConversation(conversationId);
      queue.publish();
      const current: ActiveTurnState = {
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
        ...(isMainGeneralStream ? { generalMessageId: crypto.randomUUID(), generalCreatedAt: nowTurnMs } : {}),
        ...(generalSegmentId ? { generalSegmentId } : {}),
        ...(generalSegmentBoundary ? { generalSegmentBoundary } : {}),
        ...(generalPageAnchor ? { generalPageAnchor } : {}),
        ...(generalActiveHistory !== undefined ? { generalActiveHistory } : {}),
        transcriptMode: undefined,
        danmakuDigest: null,
        wasNativeVideo: false,
        notified: false,
        toolMessages: [],
        capturedFrames: [],
        truncatedNotice: "",
        slowNoticeTimer: 0,
        firstTokenReceived: false,
        toolGeneration: 0,
        pendingVideoFrames: new Map(),
        pendingPlayerControls: new Map(),
        pendingNoteTools: new Map(),
        pendingHotComments: new Map(),
        pendingApprovalIds: new Set(),
        toolCalls: new Set()
      };
      activeTurnState = current;
      deps.ui.messagesNotice.clear(STREAM_SLOW_NOTICE_TAG);
      armStreamSlowNoticeTimer(current);
      if (preserveSnapshotNotice) {
        deps.ui.messagesNotice.show("已发送原文，保留了后来修改的草稿与图片", 4000);
      }

      const port = general && turnId
        ? await openGeneralTurnPort(general, turnId, current, branch)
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

      const baseContext = effectiveContextOverride?.context || chatSessionState.contextData;
      const contextKey = effectiveContextOverride?.contextKey || String(chatSessionState.currentContextKey || "").trim();
      current.contextKey = contextKey;
      const livePageKey = String(chatSessionState.liveContextKey || "").trim();
      const sameLiveVideo = !livePageKey || !contextKey || contextKey === livePageKey;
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
      const rawPlaybackCursor = general ? undefined :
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

      const rawRequestHistory = branch ? buildBranchRequestHistory(branch) :
        prefix.length ? [...chatSessionState.chatHistory, ...prefix] : chatSessionState.chatHistory;
      const requestHistory =
        isMainGeneralStream && current.generalSegmentId
          ? branch
            ? extractSegmentMessages(rawRequestHistory, current.generalSegmentId)
            : [...(current.generalActiveHistory ?? []), ...prefix]
          : rawRequestHistory;
      const rawAnchor =
        !isMainGeneralStream && chatSessionState.currentConversationMeta?.id === current.conversationId
          ? chatSessionState.currentConversationMeta?.summaryAnchor
          : undefined;
      const branchMutationIndex = branch
        ? (branch.kind === "continue-append" ? branch.historyIndex : branch.userIndex)
        : Number.POSITIVE_INFINITY;
      const effectiveSummaryAnchor =
        rawAnchor &&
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
        supportsSteering: !general && !branch && current.kind === "user",
        providerId,
        model: selectedModel,
        conversationId: chatSessionState.currentConversationId,
        ...(current.generalSegmentId ? { activeSegmentId: current.generalSegmentId } : {}),
        ...(isMainGeneralStream ? { generalUserText: effectiveUserInput || text } : {}),
        thinkingLevel: snapshot.thinkingLevel,
        turnKind: current.kind,
        ...(links.length ? { biliVideos: links } : {}),
        ...(page?.excludedBiliArticles ? { excludedBiliArticles: page.excludedBiliArticles } : {}),
        ...(requestedTranscriptMode ? { transcriptMode: requestedTranscriptMode } : {}),
        ...(effectiveSummaryAnchor ? { summaryAnchor: effectiveSummaryAnchor } : {}),
        webSearchEnabled,
        ...(videoFrameToolEnabled ? { videoFrameToolEnabled: true } : {}),
        ...(playerControlToolEnabled ? { playerControlToolEnabled: true } : {}),
        ...(nativeVideo ? { nativeVideo } : {}),
        ...(!general && interactionAnchor ? { interactionAnchor } : {}),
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
        contextKey,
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

  function openGeneralTurnPort(
    general: ReturnType<typeof createGeneralSession>, turnId: string, current: ActiveTurnState, branch: ActiveBranch | null
  ): Promise<ChatRuntimePort> {
    current.contextKey = chatSessionState.currentContextKey;
    if (!branch) {
      const questions = [...current.prefix, userMessageForHistory(current)]
        .filter((item): item is ChatSessionUserMessage => item.role === "user");
      return general.turnPort(turnId, { questions, initialRaw: "", initialThinking: "" },
        [...chatSessionState.chatHistory, ...questions], current.clearSummaryAnchorOnCommit);
    }
    const history = branch.originalHistory.slice(0, getBranchSliceEnd(branch));
    const question = updateBranchSources(current, branch, history);
    const answer = branch.originalHistory[branch.historyIndex];
    const initialThinking = branch.kind !== "regenerate" && answer?.role === "assistant" ? answer.thinking ?? "" : "";
    const mutationIndex = branch.kind === "continue-append" ? branch.historyIndex : branch.userIndex;
    const clearAnchor = shouldInvalidateSummaryAnchor(chatSessionState.currentConversationMeta?.summaryAnchor, mutationIndex, history);
    return general.turnPort(turnId, {
      questions: [question],
      initialRaw: branch.initialRaw,
      initialThinking,
      replaceFrom: branch.userIndex,
      ...(question.id ? { replaceMessageId: question.id } : {})
    }, history, clearAnchor);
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
    if (!current.notified) {
      deps.onTurnFailed?.({
        error: "对话已中止",
        turnKind: current.kind,
        expectedClipSignature: current.expectedClipSignature
      });
    }
    resolveTurnSettles();
  }

  function getActiveAssistantHistoryIndex(current: ActiveTurnState): number {
    const baseIndex = activeBranch
      ? getBranchSliceEnd(activeBranch)
      : chatSessionState.chatHistory.length + current.prefix.length + 1;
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

    const finalizeCommittedAssistant = (
      committedIndex: number,
      clearSummaryAnchor = false
    ): true => {
      const boundFrames = bindCapturedFramesToMessage(
        assistantMsg,
        current.capturedFrames,
        committedIndex
      );
      const persistOpts: {
        transcriptMode?: ChatTranscriptMode;
        clearSummaryAnchor?: boolean;
        danmakuDigest?: DanmakuDigest;
      } = {
        ...(current.transcriptMode ? { transcriptMode: current.transcriptMode } : {}),
        ...(clearSummaryAnchor ? { clearSummaryAnchor: true } : {}),
        ...(current.danmakuDigest ? { danmakuDigest: current.danmakuDigest } : {})
      };
      const existingAnchor = clearSummaryAnchor
        ? undefined
        : chatSessionState.currentConversationMeta?.summaryAnchor;
      const compactionSnapshot = !isStopped && current.checkHistory
        ? {
            conversationId: current.conversationId,
            providerId: current.providerId,
            model: current.selection.model,
            history: [...chatSessionState.chatHistory],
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
        })
        .catch(() => {});
      current.notified = true;
      deps.onTurnCommitted?.({
        raw: assistantMsg.content,
        historyIndex: committedIndex,
        message: assistantMsg,
        stopped: isStopped,
        capturedFrames: boundFrames,
        turnKind: current.kind,
        ...(current.transcriptMode ? { transcriptMode: current.transcriptMode } : {}),
        ...(current.wasNativeVideo ? { wasNativeVideoTurn: true } : {}),
        expectedClipSignature: current.expectedClipSignature,
        ...(current.conversationId ? { conversationId: current.conversationId } : {}),
        persistPromise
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
      const history = activeBranch.originalHistory.slice(0, getBranchSliceEnd(activeBranch));
      if (current.port?.name === GENERAL_SESSION_PORT) updateBranchSources(current, activeBranch, history);
      history.push(...current.toolMessages, assistantMsg);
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
      const committedUserIndex = chatSessionState.chatHistory.length;
      const segId = current.generalSegmentId;
      const stampedAssistant = segId
        ? { ...assistantMsg, segmentId: segId, createdAt: Date.now() }
        : assistantMsg;
      const stampedTools: ChatSessionMessage[] = segId
        ? current.toolMessages.map((msg) => ({ ...msg, segmentId: msg.segmentId || segId, createdAt: msg.createdAt ?? Date.now() }))
        : current.toolMessages;
      appendChatHistory(
        ...current.prefix,
        userMessageForHistory(current),
        ...stampedTools,
        stampedAssistant
      );
      if (current.userNode) {
        messageArea.markUserMessageCommitted?.(current.userNode, committedUserIndex + current.prefix.length);
      }
      current.earlierNodes.forEach((node, index) => messageArea.markUserMessageCommitted?.(node, committedUserIndex + index));
      for (const { node, message } of current.supplements) {
        messageArea.markUserMessageCommitted?.(node, chatSessionState.chatHistory.indexOf(message));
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
    for (const { node } of current.supplements) node.dataset.uncommittedFailedTurn = "1";
    current.notified = true;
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
      void sendTurnInternal(failedPrompt, { options, retryDraft, biliVideos: current.biliVideos }).finally(() => {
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
    deps.onTurnFailed?.({
      error: errorText,
      expectedClipSignature: failedExpectedClipSignature,
      turnKind: failedTurnKind
    });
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
      deps.ui.messagesNotice.show("模型响应较慢，可能正在思考，请稍候…", 0, { tag: STREAM_SLOW_NOTICE_TAG });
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
    deps.ui.messagesNotice.clear(STREAM_SLOW_NOTICE_TAG);
  }

  function isStreaming(): boolean {
    return Boolean(activeTurnState?.port || generalSession?.isRemote());
  }

  function hasPendingUserPrompt(): boolean {
    return Boolean(activeTurnState?.userPrompt || generalSession?.isRemote());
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
    if (current && !current.notified) {
      deps.onTurnFailed?.({
        error: "对话已中止",
        turnKind: current.kind,
        expectedClipSignature: current.expectedClipSignature
      });
    }
    resolveTurnSettles();
  }

  return {
    bindGeneralSession,
    unbindGeneralSession,
    startGeneralNewSegment,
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
