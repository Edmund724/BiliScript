import type { SendTurnOptions, SendVerdict, TurnContextOverride } from "@biliscript/reader/chat/send-options";
export type { SendTurnOptions, SendVerdict, TurnContextOverride } from "@biliscript/reader/chat/send-options";
import type { NoteExportTarget } from "@biliscript/core/settings/defaults";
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
import {
  isCompleteUserTurnBoundary,
  isSummaryAnchorValidForMessages,
  planConversationCompaction,
  shouldInvalidateSummaryAnchor,
  type SummaryAnchorLike
} from "@biliscript/core/ai/compaction";
import { buildContextKey, generateConversationId } from "@biliscript/core/ai/conversation";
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
import type { ChatNoticeSlot } from "@biliscript/reader/reader/chat-notices";
import { classifyOverviewSetupError, type OverviewSetupErrorClass } from "@biliscript/core/settings/overview-setup-error";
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
  ensureCurrentContextForSend: () => Promise<GateOutcome>;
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
  getMcpSelection?: () => ChatMcpSelection | null;
  onEditRollbackReplay?: () => void;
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
  let activePort: ChatRuntimePort | null = null;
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

  let activeTurn: ChatAssistantTurn | null = null;
  let activeBranch: ActiveBranch | null = null;
  let activeUserPrompt = "";
  let activeOutgoingPrompt = "";
  let activeUserSlashSkill: SlashSkillMeta | undefined = undefined;
  let activeUserInput = "";
  let activeUserQuote: ChatMessageQuote | undefined = undefined;
  let activeForceWebSearch = false;
  let activeClearSummaryAnchorOnCommit = false;
  let activeContextOverride: TurnContextOverride | undefined = undefined;
  let activeUserNode: HTMLDivElement | null = null;
  let activeTurnProviderId = "";
  let activeTurnKind: ChatTurnKind = "user";
  let activeTurnTranscriptMode: ChatTranscriptMode | undefined = undefined;
  let activeTurnDanmakuDigest: DanmakuDigest | null = null;
  let activeTurnWasNativeVideo = false;
  let lastResolvedTranscriptMode: { conversationId: string; mode: ChatTranscriptMode } | null = null;
  let activeExpectedClipSignature = "";
  let activeTurnStarted = false;
  let activeTurnNotified = false;
  let activeUserImages: ImagePart[] = [];
  let activeUserAttachments: TextAttachmentPart[] = [];
  let activeUserContextKey = "";
  let pendingToolMessages: ChatSessionMessage[] = [];
  let activeTurnCapturedFrames: NoteKeyframeCandidate[] = [];
  let turnTruncatedNotice = "";
  let activeConversationId = "";
  let streamSlowNoticeTimer = 0;
  let streamFirstTokenReceived = false;
  let sendInFlight = false;
  let pendingSettles: Array<() => void> = [];
  let stopWhenPortReady = false;
  let settleWatchdogTimer = 0;
  let acceptanceEpoch = 0;
  let pendingRetryDraft: {
    images: ImagePart[];
    attachments: TextAttachmentPart[];
    slashSkill?: SlashSkillMeta;
    userInput?: string;
    quote?: ChatMessageQuote;
    outgoingPrompt?: string;
    forceWebSearch?: boolean;
    turnKind?: ChatTurnKind;
    expectedClipSignature?: string;
    overrideContext?: TurnContextOverride;
    clearSummaryAnchorOnCommit?: boolean;
  } | null = null;
  let pendingSendOptions: SendTurnOptions | null = null;
  let activePreserveInputDraft = false;
  let lastAckedContextKey: string | null = null;
  const pendingVideoFrames = new Map<string, AbortController>();
  const pendingPlayerControls = new Map<string, AbortController>();
  const pendingNoteTools = new Map<string, AbortController>();
  const pendingHotComments = new Map<string, AbortController>();
  const pendingApprovalIds = new Set<string>();
  const activeToolCalls = new Set<string>();
  const inFlightCompactions = new Set<string>();
  let activeToolGeneration = 0;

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

  function isTurnActive(): boolean {
    return sendInFlight || activePort !== null;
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
    if (activePort === null) {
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
      if (mode === "stop" && activeTurn) {
        handleAssistantStopped(activeTurn, "已停止生成");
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

  async function sendTurnInternal(text: string): Promise<SendVerdict> {
    const prompt = String(text ?? "").trim();
    if (!prompt || isTurnActive()) {
      return "ignored";
    }
    invalidatePermissionRecovery();
    sendInFlight = true;
    let verdict: SendVerdict;
    try {
      verdict = await runAcceptance(prompt);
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
    } else {
      activeBranch.session.restore();
    }
  }
  function abortAllVideoFrames(): void {
    const controllers = [...pendingVideoFrames.values()];
    pendingVideoFrames.clear();
    for (const controller of controllers) controller.abort();
    const controlControllers = [...pendingPlayerControls.values()];
    pendingPlayerControls.clear();
    for (const controller of controlControllers) controller.abort();
  }
  function abortAllNoteTools(): void {
    const controllers = [...pendingNoteTools.values()];
    pendingNoteTools.clear();
    for (const controller of controllers) controller.abort();
    const commentControllers = [...pendingHotComments.values()];
    pendingHotComments.clear();
    for (const controller of commentControllers) controller.abort();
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
  function dispatchChatPortMessage(msg: ChatPortMessage | null | undefined, port: ChatRuntimePort | null): void {
    if (!msg) return;
    if (typeof msg.cachedContextKey === "string" && msg.cachedContextKey) {
      lastAckedContextKey = msg.cachedContextKey;
    }
    if (msg.transcriptMode === "full" || msg.transcriptMode === "hybrid") {
      activeTurnTranscriptMode = msg.transcriptMode;
      if (activeConversationId) {
        lastResolvedTranscriptMode = {
          conversationId: activeConversationId,
          mode: msg.transcriptMode
        };
        if (
          chatSessionState.currentConversationId === activeConversationId &&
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
      case "video-frame-cancel": {
        const controller = pendingVideoFrames.get(msg.requestId);
        pendingVideoFrames.delete(msg.requestId);
        controller?.abort();
        return;
      }
      case "note-tool-cancel": {
        const controller = pendingNoteTools.get(msg.requestId);
        pendingNoteTools.delete(msg.requestId);
        controller?.abort();
        return;
      }
      case "community-fetch-cancel": {
        const controller = pendingHotComments.get(msg.requestId);
        pendingHotComments.delete(msg.requestId);
        controller?.abort();
        return;
      }
      case "community-fetch-request": {
        if (!port) return;
        const requestPort = port;
        const controller = new AbortController();
        pendingHotComments.get(msg.requestId)?.abort();
        pendingHotComments.set(msg.requestId, controller);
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
              pendingHotComments.get(msg.requestId) !== controller ||
              activePort !== requestPort
            ) {
              return;
            }
            if (isDanmaku) {
              const dm = signals.danmaku ?? { digest: null, status: "empty" as const };
              const compacted = compactDanmakuDigest(dm.digest);
              if (compacted) {
                activeTurnDanmakuDigest = compacted;
              }
              requestPort.postMessage({
                action: "community-fetch-result",
                requestId: msg.requestId,
                kind: "danmaku",
                digest: dm.digest,
                status: dm.status,
                ...(dm.error ? { error: dm.error } : {})
              });
            } else {
              const cm = signals.hotComments ?? { comments: [], status: "empty" as const };
              requestPort.postMessage({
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
            if (controller.signal.aborted || activePort !== requestPort) return;
            try {
              const errMsg = readErrorMessage(error, String(error));
              requestPort.postMessage(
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
            if (pendingHotComments.get(msg.requestId) === controller) {
              pendingHotComments.delete(msg.requestId);
            }
          }
        })();
        return;
      }
      case "note-tool-request": {
        if (!port) return;
        const controller = new AbortController();
        pendingNoteTools.get(msg.requestId)?.abort();
        pendingNoteTools.set(msg.requestId, controller);
        void (async () => {
          try {
            if (!deps.executeNoteTool) {
              throw new Error("当前环境不支持视频笔记工具执行");
            }
            const result = await deps.executeNoteTool(msg, controller.signal);
            if (controller.signal.aborted || pendingNoteTools.get(msg.requestId) !== controller) {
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
            if (pendingNoteTools.get(msg.requestId) === controller) {
              pendingNoteTools.delete(msg.requestId);
            }
          }
        })();
        return;
      }
      case "video-frame-request": {
        if (!port) return;
        const controller = new AbortController();
        pendingVideoFrames.get(msg.requestId)?.abort();
        pendingVideoFrames.set(msg.requestId, controller);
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
                  ...(msg.detail !== undefined ? { detail: msg.detail } : {})
                }
              : msg.targetTime !== undefined
                ? msg.detail !== undefined
                  ? { times: [msg.targetTime], detail: msg.detail }
                  : msg.targetTime
                : msg.detail !== undefined
                  ? { detail: msg.detail }
                  : undefined;
            const captureResult = await deps.captureCurrentVideoFrame(captureRequest, controller.signal);
            if (controller.signal.aborted || pendingVideoFrames.get(msg.requestId) !== controller) return;
            const capturedCandidates = capturedVideoFramesToCandidates(captureResult);
            if (capturedCandidates.length > 0) {
              activeTurnCapturedFrames.push(...capturedCandidates);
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
            if (pendingVideoFrames.get(msg.requestId) === controller) {
              pendingVideoFrames.delete(msg.requestId);
            }
          }
        })();
        return;
      }
      case "player-control-cancel": {
        const controller = pendingPlayerControls.get(msg.requestId);
        pendingPlayerControls.delete(msg.requestId);
        controller?.abort();
        return;
      }
      case "player-control-request": {
        if (!port) return;
        const requestPort = port;
        const controller = new AbortController();
        pendingPlayerControls.get(msg.requestId)?.abort();
        pendingPlayerControls.set(msg.requestId, controller);
        void (async () => {
          try {
            const result: VideoPlayerControlResult = deps.executePlayerControl
              ? await deps.executePlayerControl(msg.command, controller.signal)
              : { ok: false, action: msg.command.action, error: "当前页面不支持播放器控制" };
            if (
              controller.signal.aborted ||
              pendingPlayerControls.get(msg.requestId) !== controller ||
              activePort !== requestPort
            ) {
              return;
            }
            requestPort.postMessage({
              action: "player-control-result",
              requestId: msg.requestId,
              result
            });
          } catch (error) {
            if (controller.signal.aborted || activePort !== requestPort) return;
            try {
              requestPort.postMessage({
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
            if (pendingPlayerControls.get(msg.requestId) === controller) {
              pendingPlayerControls.delete(msg.requestId);
            }
          }
        })();
        return;
      }
      case "reasoning":
        handleFirstStreamToken();
        noteBranchOutput(msg.data);
        activeTurn?.appendThinking(msg.data);
        return;
      case "token":
        handleFirstStreamToken();
        noteBranchOutput(msg.data);
        activeTurn?.appendToken(msg.data);
        return;
      case "token-batch":
        handleFirstStreamToken();
        for (const token of Array.isArray(msg.data) ? msg.data : []) {
          if (typeof token === "string") {
            noteBranchOutput(token);
            activeTurn?.appendToken(token);
          }
        }
        return;
      case "stream-reset": {
        const nextGeneration = typeof msg.generation === "number" ? msg.generation : activeToolGeneration + 1;
        if (nextGeneration <= activeToolGeneration) {
          return;
        }
        activeToolGeneration = nextGeneration;
        pendingToolMessages = [];
        turnTruncatedNotice = "";
        if (activeBranch) {
          activeBranch.hasNewOutput = false;
        }
        activeToolCalls.clear();
        pendingApprovalIds.clear();
        activeTurn?.reset();
        return;
      }
      case "done":
        finalizeAssistant(activeTurn);
        return;
      case "stopped":
        handleAssistantStopped(activeTurn, msg.reason || "已停止生成");
        return;
      case "error": {
        if (msg.code === "subtitle-body-missing") {
          lastAckedContextKey = null;
        }
        const hostPermissionStatus = getHostPermissionGateStatus(msg.error);
        const setupErrorClass = hostPermissionStatus === null ? classifyOverviewSetupError(msg.error) : null;
        const setupProviderId = activeTurnProviderId;
        showAssistantError(activeTurn, msg.error || "未知错误");
        if (setupErrorClass) {
          deps.ui.onSetupRequired?.(setupErrorClass, setupProviderId);
        }
        return;
      }
      case "notice":
        if (msg.code === "truncated") {
          turnTruncatedNotice = String(msg.data || "");
        } else {
          deps.ui.messagesNotice.show(msg.data, 4000);
        }
        return;
      case "tool-approval-request": {
        if (!port || !activeTurn) return;
        if (typeof msg.generation === "number" && msg.generation !== activeToolGeneration) {
          return;
        }
        const requestPort = port;
        const requestConvId = activeConversationId;
        pendingApprovalIds.add(msg.requestId);
        clearStreamSlowNoticeTimer();
        deps.ui.messagesNotice.clear(STREAM_SLOW_NOTICE_TAG);
        activeTurn.showToolApproval?.(msg, (decision) => {
          pendingApprovalIds.delete(msg.requestId);
          if (decision === "allow-session" && requestConvId) {
            approveToolForSession(requestConvId, msg.approvalKey);
          }
          if (activePort === requestPort) {
            try {
              requestPort.postMessage({
                action: "tool-approval-result",
                requestId: msg.requestId,
                decision
              });
            } catch {
            }
            if (!activeToolCalls.size && !pendingApprovalIds.size && !streamFirstTokenReceived) {
              armStreamSlowNoticeTimer();
            }
          }
        });
        return;
      }
      case "tool-approval-cancel": {
        if (typeof msg.generation === "number" && msg.generation !== activeToolGeneration) {
          return;
        }
        pendingApprovalIds.delete(msg.requestId);
        activeTurn?.cancelToolApproval?.(msg.requestId);
        return;
      }
      case "tool-status": {
        if (typeof msg.generation === "number" && msg.generation !== activeToolGeneration) {
          return;
        }
        const activityId = msg.callId || `${msg.tool || "web_search"}:${msg.query}`;
        if (msg.status === "searching") {
          activeToolCalls.add(activityId);
          clearStreamSlowNoticeTimer();
          deps.ui.messagesNotice.clear(STREAM_SLOW_NOTICE_TAG);
        } else {
          activeToolCalls.delete(activityId);
          if (!activeToolCalls.size && !pendingApprovalIds.size && activePort && !streamFirstTokenReceived) {
            armStreamSlowNoticeTimer();
          }
        }
        activeTurn?.applySearchStatus(msg);
        return;
      }
      case "tool-turn":
        if (typeof msg.generation === "number" && msg.generation !== activeToolGeneration) {
          return;
        }
        if (Array.isArray(msg.messages)) {
          const consumedThinking = activeTurn?.consumeSegmentThinking?.() ?? "";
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
          pendingToolMessages.push(...validMessages);
        }
        return;
      case "cost-guard": {
        if (deps.isCostGuardEnabled && !deps.isCostGuardEnabled()) {
          try {
            port?.postMessage({ action: "cost-guard-confirm", ok: true });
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
        const replyPort = port;
        const guardMessage =
          typeof msg.data?.message === "string" && msg.data.message
            ? msg.data.message
            : "当前视频较长，进行「AI 对话」全片分析预计需要多次调用，是否继续？";
        void Promise.resolve(confirmCostGuard(guardMessage)).then((ok) => {
          try {
            replyPort?.postMessage({ action: "cost-guard-confirm", ok: Boolean(ok) });
          } catch {
          }
        });
        return;
      }
      case "compact-history-result":
        return;
      default: {
        const _exhaustive: never = msg;
        void _exhaustive;
        return;
      }
    }
  }

  async function sendTurn(text: string, options?: SendTurnOptions): Promise<SendVerdict> {
    const canAttempt = Boolean(String(text ?? "").trim()) && !isTurnActive();
    if (canAttempt) {
      pendingSendOptions = options ?? null;
    }
    messageArea.setRegenerationDisabled(true);
    try {
      return await sendTurnInternal(text);
    } finally {
      if (canAttempt) {
        pendingSendOptions = null;
      }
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
      ...(!meta || meta.resolvedContext ? [chatSessionState.contextData] : [])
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
    if (
      (kind === "regenerate" || kind === "continue-empty") &&
      branchUser?.role === "user"
    ) {
      if (branchUser.slashSkill && deps.expandSlashSkill) {
        const expanded = deps.expandSlashSkill(branchUser.slashSkill, branchUser.userInput ?? "");
        pendingSendOptions = {
          outgoingPrompt: buildQuoteInjectedOutgoingPrompt(expanded.outgoingPrompt, branchUser.quote),
          forceWebSearch: expanded.forceWebSearch,
          turnKind: expanded.turnKind
        };
      } else if (branchUser.quote) {
        pendingSendOptions = {
          outgoingPrompt: buildQuoteInjectedOutgoingPrompt(userPrompt, branchUser.quote)
        };
      }
    }
    void sendTurnInternal(sendPrompt).then((verdict) => {
      pendingSendOptions = null;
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

    const verdict = await sendTurn(historyContent, sendOpts);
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

  function retryFailedTurn(
    prompt: string,
    images: ImagePart[],
    attachments: TextAttachmentPart[] = [],
    extra?: {
      slashSkill?: SlashSkillMeta;
      userInput?: string;
      quote?: ChatMessageQuote;
      outgoingPrompt?: string;
      forceWebSearch?: boolean;
      turnKind?: ChatTurnKind;
      expectedClipSignature?: string;
      overrideContext?: TurnContextOverride;
      clearSummaryAnchorOnCommit?: boolean;
    }
  ): void {
    if (isTurnActive()) {
      return;
    }
    invalidatePermissionRecovery();
    pendingRetryDraft = {
      images: images.map((img) => ({ ...img })),
      attachments: attachments.map((att) => ({ ...att })),
      ...(extra?.slashSkill ? { slashSkill: extra.slashSkill } : {}),
      ...(extra?.userInput !== undefined ? { userInput: extra.userInput } : {}),
      ...(extra?.quote ? { quote: { ...extra.quote } } : {}),
      ...(extra?.outgoingPrompt !== undefined ? { outgoingPrompt: extra.outgoingPrompt } : {}),
      ...(extra?.forceWebSearch ? { forceWebSearch: true } : {}),
      ...(extra?.turnKind ? { turnKind: extra.turnKind } : {}),
      ...(extra?.expectedClipSignature ? { expectedClipSignature: extra.expectedClipSignature } : {}),
      ...(extra?.overrideContext ? { overrideContext: extra.overrideContext } : {}),
      ...(extra?.clearSummaryAnchorOnCommit ? { clearSummaryAnchorOnCommit: true } : {})
    };
    messageArea.setRegenerationDisabled(true);
    void sendTurnInternal(prompt)
      .then((verdict) => {
        if (verdict !== "accepted" && pendingRetryDraft) {
          pendingRetryDraft = null;
        }
      })
      .finally(() => {
        if (!isTurnActive()) {
          messageArea.setRegenerationDisabled(false);
        }
      });
  }

  function retryFailedTurnWithSubtitle(
    prompt: string,
    images: ImagePart[],
    attachments: TextAttachmentPart[] = [],
    extra?: {
      slashSkill?: SlashSkillMeta;
      userInput?: string;
      quote?: ChatMessageQuote;
      outgoingPrompt?: string;
      forceWebSearch?: boolean;
      turnKind?: ChatTurnKind;
      expectedClipSignature?: string;
      overrideContext?: TurnContextOverride;
      clearSummaryAnchorOnCommit?: boolean;
    }
  ): void {
    if (isTurnActive()) {
      return;
    }
    deps.onDisableNativeVideo?.();
    retryFailedTurn(prompt, images, attachments, extra);
  }

  async function runAcceptance(text: string): Promise<SendVerdict> {
    const epoch = acceptanceEpoch;
    const retryDraft = pendingRetryDraft;
    pendingRetryDraft = null;
    const sendOptions = pendingSendOptions;
    pendingSendOptions = null;
    const preserveInputDraft = Boolean(sendOptions?.preserveInputDraft);
    const interactionAnchor = sendOptions?.interactionAnchor;
    try {
      deps.ui.hideHistoryPopover();

      const providerId = deps.getProviderId();
      const selectedModel = deps.getSelectedModel();
      if (!providerId || !selectedModel) {
        deps.ui.showSetupBlockedState();
        return "blocked";
      }

      const branch = activeBranch;
      const branched = branch !== null;
      const effectiveContextOverride: TurnContextOverride | undefined = branch
        ? {
            context: branch.context,
            contextKey: branch.contextKey,
            contextMismatched: branch.contextMismatched
          }
        : (sendOptions?.overrideContext ?? retryDraft?.overrideContext);
      const inputSnapshot = deps.input.value;
      const overrideImages = sendOptions?.overrideImages;
      const hasOverrideImages = Array.isArray(overrideImages);
      const imageSnapshot = branched
        ? []
        : hasOverrideImages
          ? overrideImages.map((img) => ({ ...img }))
          : preserveInputDraft
            ? []
            : (retryDraft ? retryDraft.images : (deps.getInputImages?.() ?? []));
      const attachmentSnapshot = branched || preserveInputDraft || hasOverrideImages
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
        : await deps.ensureCurrentContextForSend();
      if (epoch !== acceptanceEpoch) {
        return "blocked";
      }
      if (!outcome.pass) {
        return "blocked";
      }
      const currentMeta = chatSessionState.currentConversationMeta;
      if (!branched && !effectiveContextOverride && !currentMeta?.pinnedContext && currentMeta?.contextKey && currentMeta.contextKey !== chatSessionState.currentContextKey) {
        clearConversationIdentity();
      }

      deps.ui.removeCenteredState();
      deps.ui.removeSuggestions();
      const effectiveSlashSkill = branched ? undefined : (sendOptions?.slashSkill ?? retryDraft?.slashSkill);
      const effectiveUserInput = branched ? "" : String(sendOptions?.userInput ?? retryDraft?.userInput ?? "");
      const effectiveQuote = branched ? undefined : (sendOptions?.quote ?? retryDraft?.quote);
      const effectiveOutgoingPrompt = sendOptions?.outgoingPrompt ?? retryDraft?.outgoingPrompt ?? text;
      const effectiveForceWebSearch = Boolean(sendOptions?.forceWebSearch ?? retryDraft?.forceWebSearch);
      const effectiveClearSummaryAnchorOnCommit = Boolean(
        sendOptions?.clearSummaryAnchorOnCommit ?? retryDraft?.clearSummaryAnchorOnCommit
      );
      const webSearchEnabled = effectiveForceWebSearch || chatSessionState.webSearchEnabled === true;
      let preserveSnapshotNotice = false;
      if (!branched) {
        messageArea.clearUncommittedFailedTurns?.();
        const appendedUserNode = messageArea.appendUserMessage(text, {
          source: "live",
          images: imageSnapshot,
          ...(attachmentSnapshot.length ? { attachments: attachmentSnapshot } : {}),
          ...(effectiveSlashSkill ? { slashSkill: effectiveSlashSkill, userInput: effectiveUserInput } : {}),
          ...(effectiveQuote ? { quote: effectiveQuote } : {})
        });
        activeUserNode = isTagElement(appendedUserNode, "div") ? appendedUserNode : null;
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
          if (retryDraft.quote && deps.getInputQuote && deps.takeInputQuote) {
            const currentQuote = deps.getInputQuote();
            if (quotesEqual(currentQuote, retryDraft.quote)) {
              deps.takeInputQuote(retryDraft.quote);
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
      } else {
        activeUserNode = null;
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
      const attachments = branch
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
      activeUserPrompt = text;
      activeOutgoingPrompt = effectiveOutgoingPrompt;
      activeUserSlashSkill = effectiveSlashSkill;
      activeUserInput = effectiveUserInput;
      activeUserQuote = effectiveQuote ? { ...effectiveQuote } : undefined;
      activeForceWebSearch = effectiveForceWebSearch;
      activeClearSummaryAnchorOnCommit = effectiveClearSummaryAnchorOnCommit;
      activeContextOverride = effectiveContextOverride
        ? {
            context: effectiveContextOverride.context ? { ...effectiveContextOverride.context } : null,
            contextKey: effectiveContextOverride.contextKey,
            contextMismatched: effectiveContextOverride.contextMismatched
          }
        : undefined;
      activeUserImages = images;
      activeUserAttachments = attachments;
      activePreserveInputDraft = preserveInputDraft;
      activeTurnProviderId = providerId;
      activeTurnKind = branch
        ? (sendOptions?.turnKind ?? "user")
        : (sendOptions?.turnKind ?? retryDraft?.turnKind ?? "user");
      activeTurnWasNativeVideo = false;
      activeExpectedClipSignature = branch
        ? ""
        : String(sendOptions?.expectedClipSignature || retryDraft?.expectedClipSignature || "");
      activeTurnStarted = true;
      activeTurnNotified = false;
      pendingToolMessages = [];
      turnTruncatedNotice = "";
      if (!chatSessionState.currentConversationId) {
        ensureConversationId(generateConversationId());
      }
      activeConversationId = chatSessionState.currentConversationId;
      syncSessionToolApprovalConversation(activeConversationId);
      activeTurn = branch?.session.turn ?? messageArea.appendAssistantMessage({ source: "live" });
      activeToolCalls.clear();
      pendingApprovalIds.clear();
      startStreamSlowNoticeTimer();
      if (preserveSnapshotNotice) {
        deps.ui.messagesNotice.show("已发送原文，保留了后来修改的草稿与图片", 4000);
      }
      streamFirstTokenReceived = false;

      const port = await deps.connectPort();
      if (epoch !== acceptanceEpoch) {
        try { port.disconnect(); } catch {}
        return "blocked";
      }
      activePort = port;

      port.onMessage.addListener((msg) => {
        if (activePort !== port) return;
        if (!isChatPortMessage(msg)) return;
        dispatchChatPortMessage(msg, port);
      });

      port.onDisconnect.addListener(() => {
        consumeRuntimeLastError();
        if (activePort !== port) return;
        activePort = null;
        lastAckedContextKey = null;
        if (activeTurn) {
          const disconnectingTurn = activeTurn;
          activeTurn = null;
          showAssistantError(disconnectingTurn, "对话连接已中断，请重试", { searchStatus: "cancelled" });
          return;
        }
        resetStreamState();
        setStreamingUiState(false);
      });

      const baseContext = effectiveContextOverride?.context || chatSessionState.contextData;
      const contextKey = effectiveContextOverride?.contextKey || String(chatSessionState.currentContextKey || "").trim();
      activeUserContextKey = contextKey;
      const livePageKey = String(chatSessionState.liveContextKey || "").trim();
      const sameLiveVideo = !livePageKey || !contextKey || contextKey === livePageKey;
      const contextMismatched = Boolean(effectiveContextOverride?.contextMismatched);
      const liveSnapshot = !contextMismatched && sameLiveVideo ? chatSessionState.liveContextData : null;
      const isVideoNoteTurn = activeTurnKind === "video-note";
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
          if (epoch !== acceptanceEpoch) {
            try { port.disconnect(); } catch {}
            if (activePort === port) {
              activePort = null;
            }
            return "blocked";
          }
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
      activeTurnDanmakuDigest =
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
        !contextMismatched && sameLiveVideo ? deps.getNativeVideoPayload?.() ?? null : null;
      const nativeVideo: NativeVideoContextPayload | undefined =
        rawNativeVideo?.enabled && rawNativeVideo.videoUrl ? rawNativeVideo : undefined;
      const wasNativeVideoTurn = Boolean(nativeVideo);
      activeTurnWasNativeVideo = wasNativeVideoTurn;
      if (wasNativeVideoTurn) {
        delete context.subtitleBody;
      } else {
        if (subtitleCount > 0) {
          activeTurn?.setSubtitleContextCount?.(subtitleCount);
        }
        if (contextKey && lastAckedContextKey === contextKey) {
          delete context.subtitleBody;
        }
      }
      const rawPlaybackCursor = !contextMismatched && sameLiveVideo ? deps.getPlaybackCursorSeconds?.() : undefined;
      const playbackCursorSeconds =
        typeof rawPlaybackCursor === "number" && Number.isFinite(rawPlaybackCursor) && rawPlaybackCursor >= 0
          ? rawPlaybackCursor
          : undefined;
      const videoFrameToolEnabled =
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
      if (epoch !== acceptanceEpoch) {
        try { port.disconnect(); } catch {}
        if (activePort === port) {
          activePort = null;
        }
        return "blocked";
      }

      const persistedTranscriptMode =
        chatSessionState.currentConversationMeta?.id === activeConversationId
          ? chatSessionState.currentConversationMeta?.transcriptMode
          : undefined;
      const requestedTranscriptMode: ChatTranscriptMode | undefined =
        sendOptions?.transcriptMode ??
        (lastResolvedTranscriptMode && lastResolvedTranscriptMode.conversationId === activeConversationId
          ? lastResolvedTranscriptMode.mode
          : persistedTranscriptMode);
      activeTurnTranscriptMode = requestedTranscriptMode;

      const requestHistory = branch ? buildBranchRequestHistory(branch) : chatSessionState.chatHistory;
      const rawAnchor =
        chatSessionState.currentConversationMeta?.id === activeConversationId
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

      const sessionApprovedTools = getSessionApprovedTools(activeConversationId);
      const mcpSelection = activeTurnKind === "user" ? (deps.getMcpSelection?.() ?? null) : null;
      const noteExportTarget = deps.getNoteExportTarget?.();
      const noteDownloadSubdir = deps.getNoteDownloadSubdir?.();

      port.postMessage({
        action: "chat",
        providerId,
        model: deps.getSelectedModel() || "",
        conversationId: chatSessionState.currentConversationId,
        thinkingLevel: chatSessionState.aiThinkingLevel,
        turnKind: activeTurnKind,
        ...(requestedTranscriptMode ? { transcriptMode: requestedTranscriptMode } : {}),
        ...(effectiveSummaryAnchor ? { summaryAnchor: effectiveSummaryAnchor } : {}),
        webSearchEnabled,
        ...(videoFrameToolEnabled ? { videoFrameToolEnabled: true } : {}),
        ...(playerControlToolEnabled ? { playerControlToolEnabled: true } : {}),
        ...(nativeVideo ? { nativeVideo } : {}),
        ...(interactionAnchor ? { interactionAnchor } : {}),
        ...(playbackCursorSeconds !== undefined ? { playbackCursorSeconds } : {}),
        ...(sessionApprovedTools.length > 0 ? { sessionApprovedTools } : {}),
        ...(mcpSelection?.enabled ? { mcpSelection } : {}),
        ...(noteExportTarget !== undefined ? { noteExportTarget } : {}),
        ...(noteDownloadSubdir ? { noteDownloadSubdir } : {}),
        context,
        contextKey,
        prompt: activeOutgoingPrompt || text,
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
      const streamTurn = activeTurn;
      if (streamTurn) {
        showAssistantError(streamTurn, err);
      } else {
        resetStreamState();
        setStreamingUiState(false);
      }
      activeTurn = null;
      resolveTurnSettles();
      return "accepted";
    }
    return "accepted";
  }

  function endStream(streamTurn: ChatAssistantTurn, renderStep: ((turn: ChatAssistantTurn) => void) | undefined): void {
    const endedTurnStarted = activeTurnStarted;
    const endedTurnKind = activeTurnKind;
    const endedExpectedClipSignature = activeExpectedClipSignature;
    abortAllVideoFrames();
    abortAllNoteTools();
    clearStreamRuntimeState();
    if (renderStep) {
      renderStep(streamTurn);
    }
    const emitUnsettledFailure = endedTurnStarted && !activeTurnNotified;
    activeTurnStarted = false;
    activeTurnNotified = false;
    pendingToolMessages = [];
    activeTurnCapturedFrames = [];
    activeBranch = null;
    activeUserPrompt = "";
    activeOutgoingPrompt = "";
    activeUserSlashSkill = undefined;
    activeUserInput = "";
    activeUserQuote = undefined;
    activeForceWebSearch = false;
    activeClearSummaryAnchorOnCommit = false;
    activeContextOverride = undefined;
    activeUserNode = null;
    activeUserImages = [];
    activeUserAttachments = [];
    activePreserveInputDraft = false;
    activeUserContextKey = "";
    activeTurnProviderId = "";
    activeTurnKind = "user";
    activeTurnTranscriptMode = undefined;
    activeTurnDanmakuDigest = null;
    activeTurnWasNativeVideo = false;
    activeExpectedClipSignature = "";
    activeToolCalls.clear();
    pendingApprovalIds.clear();
    activeToolGeneration = 0;
    if (activePort) {
      try { activePort.disconnect(); } catch {}
      activePort = null;
    }
    setStreamingUiState(false);
    if (!deps.input.inert && !deps.input.closest("[inert]")) {
      deps.input.focus({ preventScroll: true });
    }
    scrollToBottom();
    if (emitUnsettledFailure) {
      deps.onTurnFailed?.({
        error: "对话已中止",
        turnKind: endedTurnKind,
        expectedClipSignature: endedExpectedClipSignature
      });
    }
    resolveTurnSettles();
  }

  function getActiveAssistantHistoryIndex(): number {
    const baseIndex = activeBranch
      ? getBranchSliceEnd(activeBranch)
      : chatSessionState.chatHistory.length + 1;
    return baseIndex + pendingToolMessages.length;
  }

  function scheduleBackgroundCompactionIfNeeded(snapshot: {
    conversationId: string;
    providerId: string;
    model: string;
    history: ChatSessionMessage[];
    summaryAnchor?: SummaryAnchorLike;
  }): void {
    const conversationId = String(snapshot.conversationId || "").trim();
    if (!conversationId || snapshot.history.length === 0) {
      return;
    }
    const plan = planConversationCompaction(snapshot.history, snapshot.summaryAnchor);
    if (!plan) {
      return;
    }
    const dedupeKey = `${conversationId}:${plan.coveredMessageCount}`;
    if (inFlightCompactions.has(dedupeKey)) {
      return;
    }
    inFlightCompactions.add(dedupeKey);
    void (async () => {
      let compactPort: ChatRuntimePort | null = null;
      let settled = false;
      const cleanup = () => {
        if (settled) {
          return;
        }
        settled = true;
        inFlightCompactions.delete(dedupeKey);
        if (compactPort) {
          try {
            compactPort.disconnect();
          } catch {}
          compactPort = null;
        }
      };
      try {
        compactPort = await deps.connectPort();
        compactPort.onMessage.addListener((rawMsg) => {
          if (!isChatPortMessage(rawMsg) || rawMsg.type !== "compact-history-result" || rawMsg.conversationId !== conversationId) {
            return;
          }
          const msg = rawMsg;
          if (msg.ok && msg.summaryAnchor) {
            const nextAnchor = msg.summaryAnchor;
            const currentMeta = chatSessionState.currentConversationMeta;
            const currentHistory = chatSessionState.chatHistory;
            const prevCovered = Number(currentMeta?.summaryAnchor?.coveredMessageCount) || 0;
            const boundaryMatches =
              isCompleteUserTurnBoundary(currentHistory, nextAnchor.coveredMessageCount) &&
              String(currentHistory[nextAnchor.coveredMessageCount - 1]?.content ?? "") ===
                plan.expectedBoundaryContent;
            if (
              chatSessionState.currentConversationId === conversationId &&
              currentMeta &&
              nextAnchor.coveredMessageCount > prevCovered &&
              boundaryMatches
            ) {
              applyConversationIdentity({
                meta: {
                  ...currentMeta,
                  summaryAnchor: { ...nextAnchor }
                }
              });
            }
          }
          cleanup();
        });
        compactPort.onDisconnect.addListener(() => {
          consumeRuntimeLastError();
          cleanup();
        });
        compactPort.postMessage({
          action: "compact-history",
          conversationId,
          providerId: snapshot.providerId,
          model: snapshot.model,
          previousSummaryText: plan.previousSummaryText,
          batchMessages: plan.batchMessages,
          coveredMessageCount: plan.coveredMessageCount,
          ...(plan.expectedCoveredMessageIds
            ? { expectedCoveredMessageIds: plan.expectedCoveredMessageIds }
            : {}),
          expectedBoundaryContent: plan.expectedBoundaryContent
        });
      } catch {
        cleanup();
      }
    })();
  }

  function commitAssistantTurn(
    raw: string,
    opts: { thinking?: string; stopped?: boolean } = {}
  ): boolean {
    const thinkingText = typeof opts.thinking === "string" && opts.thinking.trim() ? opts.thinking : undefined;
    const hasContent = Boolean(raw && raw.trim());
    const hasThinking = Boolean(
      thinkingText ||
      pendingToolMessages.some((m) => m.role === "assistant" && typeof m.thinking === "string" && m.thinking.trim())
    );
    const isStopped = Boolean(opts.stopped);

    const assistantMsg: ChatSessionMessage = {
      role: "assistant",
      content: raw || ""
    };
    if (thinkingText !== undefined) {
      assistantMsg.thinking = thinkingText;
    }
    if (isStopped) {
      assistantMsg.stopped = true;
    }

    const finalizeCommittedAssistant = (
      committedIndex: number,
      clearSummaryAnchor = false
    ): true => {
      const boundFrames = bindCapturedFramesToMessage(
        assistantMsg,
        activeTurnCapturedFrames,
        committedIndex
      );
      const persistOpts: {
        transcriptMode?: ChatTranscriptMode;
        clearSummaryAnchor?: boolean;
        danmakuDigest?: DanmakuDigest;
      } = {
        ...(activeTurnTranscriptMode ? { transcriptMode: activeTurnTranscriptMode } : {}),
        ...(clearSummaryAnchor ? { clearSummaryAnchor: true } : {}),
        ...(activeTurnDanmakuDigest ? { danmakuDigest: activeTurnDanmakuDigest } : {})
      };
      const existingAnchor = clearSummaryAnchor
        ? undefined
        : chatSessionState.currentConversationMeta?.summaryAnchor;
      const compactionSnapshot = !isStopped
        ? {
            conversationId: activeConversationId,
            providerId: activeTurnProviderId,
            model: deps.getSelectedModel() || "",
            history: [...chatSessionState.chatHistory],
            ...(existingAnchor !== undefined ? { summaryAnchor: existingAnchor } : {})
          }
        : null;
      const persistPromise = Promise.resolve(
        deps.store.persistCurrent(Object.keys(persistOpts).length > 0 ? persistOpts : undefined)
      )
        .then(() => {
          if (compactionSnapshot) {
            scheduleBackgroundCompactionIfNeeded(compactionSnapshot);
          }
        })
        .catch(() => {});
      pendingToolMessages = [];
      activeTurnCapturedFrames = [];
      activeTurnNotified = true;
      deps.onTurnCommitted?.({
        raw: assistantMsg.content,
        historyIndex: committedIndex,
        message: assistantMsg,
        stopped: isStopped,
        capturedFrames: boundFrames,
        turnKind: activeTurnKind,
        ...(activeTurnTranscriptMode ? { transcriptMode: activeTurnTranscriptMode } : {}),
        ...(activeTurnWasNativeVideo ? { wasNativeVideoTurn: true } : {}),
        expectedClipSignature: activeExpectedClipSignature,
        ...(activeConversationId ? { conversationId: activeConversationId } : {}),
        persistPromise
      });
      return true;
    };

    if (activeBranch) {
      if (!deps.store.isCurrent(activeConversationId)) {
        pendingToolMessages = [];
        return false;
      }
      if (isStopped && (!activeBranch.hasNewOutput || (!hasContent && !hasThinking))) {
        pendingToolMessages = [];
        return false;
      }
      const history = activeBranch.originalHistory.slice(0, getBranchSliceEnd(activeBranch));
      history.push(...pendingToolMessages, assistantMsg);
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

    if (activeUserPrompt && deps.store.isCurrent(activeConversationId)) {
      const committedUserIndex = chatSessionState.chatHistory.length;
      appendChatHistory(
        {
          role: "user",
          content: activeUserPrompt,
          ...(activeUserSlashSkill ? { slashSkill: activeUserSlashSkill, userInput: activeUserInput } : {}),
          ...(activeUserQuote ? { quote: { ...activeUserQuote } } : {}),
          ...(activeUserImages.length ? { images: activeUserImages } : {}),
          ...(activeUserAttachments.length ? { attachments: activeUserAttachments } : {}),
          ...(activeUserContextKey ? { contextKey: activeUserContextKey } : {})
        },
        ...pendingToolMessages,
        assistantMsg
      );
      if (activeUserNode) {
        messageArea.markUserMessageCommitted?.(activeUserNode, committedUserIndex);
      }
      return finalizeCommittedAssistant(
        chatSessionState.chatHistory.length - 1,
        activeClearSummaryAnchorOnCommit
      );
    }
    pendingToolMessages = [];
    activeTurnCapturedFrames = [];
    return true;
  }

  function finalizeAssistant(streamTurn: ChatAssistantTurn | null): void {
    if (!streamTurn) {
      return;
    }
    endStream(streamTurn, (turn) => {
      const raw = turn.finish({
        userPrompt: activeBranch?.userPrompt || activeUserPrompt,
        historyIndex: getActiveAssistantHistoryIndex()
      });
      const thinking =
        pendingToolMessages.length > 0
          ? turn.getSegmentThinking?.()
          : turn.getThinking?.();
      appendTruncatedBadge(turn);
      const committed = commitAssistantTurn(raw, thinking !== undefined ? { thinking } : {});
      settleActiveBranchSession(committed);
    });
  }

  function appendTruncatedBadge(turn: ChatAssistantTurn): void {
    if (!turnTruncatedNotice) {
      return;
    }
    turn.markTruncated(turnTruncatedNotice);
  }

  function showAssistantError(
    streamTurn: ChatAssistantTurn | null,
    error: unknown,
    opts?: { searchStatus?: "failed" | "cancelled" }
  ): void {
    if (!streamTurn) {
      return;
    }
    activeTurnNotified = true;
    const isNewTurn =
      !activeBranch &&
      (Boolean(activeUserPrompt) || activeUserImages.length > 0 || activeUserAttachments.length > 0);
    const failedPrompt = activeUserPrompt;
    const failedOutgoingPrompt = activeOutgoingPrompt;
    const failedSlashSkill = activeUserSlashSkill;
    const failedUserInput = activeUserInput;
    const failedQuote = activeUserQuote ? { ...activeUserQuote } : undefined;
    const failedForceWebSearch = activeForceWebSearch;
    const failedTurnKind = activeTurnKind;
    const failedExpectedClipSignature = activeExpectedClipSignature;
    const failedClearSummaryAnchor = activeClearSummaryAnchorOnCommit;
    const failedContextOverride = activeContextOverride;
    const failedImages = activeUserImages.map((img) => ({ ...img }));
    const failedAttachments = activeUserAttachments.map((att) => ({ ...att }));
    const restoreDraftOnFail = !activePreserveInputDraft;
    const failedUserNode = activeUserNode;
    const failedConversationId = activeConversationId || chatSessionState.currentConversationId;
    const failedContextKey = String(chatSessionState.currentContextKey || "");
    const failedProviderId = activeTurnProviderId;
    const wasNativeVideoTurn = activeTurnWasNativeVideo;
    const errorText = readErrorMessage(error, String(error ?? ""));
    const hostPermissionStatus = getHostPermissionGateStatus(error);
    const isSetupError = hostPermissionStatus === null && classifyOverviewSetupError(errorText) !== null;
    const resolvedPermissionOrigin =
      isNewTurn && !isSetupError && hostPermissionStatus === "denied"
        ? resolveProviderOrigin(failedProviderId)
        : null;
    const isPermissionDenied = Boolean(resolvedPermissionOrigin);
    const isNativeVideoRuntimeFailure = wasNativeVideoTurn && !isSetupError && hostPermissionStatus === null;
    const retryExtra = {
      ...(failedSlashSkill ? { slashSkill: failedSlashSkill, userInput: failedUserInput } : {}),
      ...(failedQuote ? { quote: failedQuote } : {}),
      ...(failedOutgoingPrompt ? { outgoingPrompt: failedOutgoingPrompt } : {}),
      ...(failedForceWebSearch ? { forceWebSearch: true } : {}),
      ...(failedTurnKind !== "user" ? { turnKind: failedTurnKind } : {}),
      ...(failedExpectedClipSignature ? { expectedClipSignature: failedExpectedClipSignature } : {}),
      ...(failedContextOverride ? { overrideContext: failedContextOverride } : {}),
      ...(failedClearSummaryAnchor ? { clearSummaryAnchorOnCommit: true } : {})
    };
    const retryTail = () => retryFailedTurn(failedPrompt, failedImages, failedAttachments, retryExtra);
    let renderedErrorText = "";
    endStream(streamTurn, (turn) => {
      const rawMessage = `${errorText}${imageUnsupportedErrorHint(errorText, activeUserImages)}`;
      const displayMessage = isNativeVideoRuntimeFailure
        ? formatNativeVideoRuntimeError(error, { allowSubtitleRetryAction: isNewTurn })
        : `错误：${rawMessage}`;
      renderedErrorText = displayMessage;
      const onRetry = isNewTurn && !isSetupError && !isPermissionDenied
        ? retryTail
        : undefined;
      const onRetryWithSubtitle = isNewTurn && isNativeVideoRuntimeFailure
        ? () => retryFailedTurnWithSubtitle(failedPrompt, failedImages, failedAttachments, retryExtra)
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
    if (isPermissionDenied && resolvedPermissionOrigin && streamTurn.node) {
      permissionReadyTurnNode = null;
      permissionRecovery.arm(resolvedPermissionOrigin, {
        turn: streamTurn,
        node: streamTurn.node,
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

  function handleAssistantStopped(streamTurn: ChatAssistantTurn | null, reason: string): void {
    if (!streamTurn) {
      return;
    }
    endStream(streamTurn, (turn) => {
      const { raw } = turn.stop(reason, {
        userPrompt: activeBranch?.userPrompt || activeUserPrompt,
        historyIndex: getActiveAssistantHistoryIndex()
      });
      const thinking =
        pendingToolMessages.length > 0
          ? turn.getSegmentThinking?.()
          : turn.getThinking?.();
      const committed = commitAssistantTurn(raw, {
        ...(thinking !== undefined ? { thinking } : {}),
        stopped: true
      });
      settleActiveBranchSession(committed);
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
    if (!activePort) {
      return;
    }
    pendingApprovalIds.clear();
    activeTurn?.cancelToolApproval?.();
    setStreamingUiState(true, { stopping: true });
    try {
      activePort.postMessage({ action: "stop" });
      armStopWatchdog("stop");
    } catch {
      resetStreamState();
      setStreamingUiState(false);
    }
  }

  function clearStreamSlowNoticeTimer(): void {
    if (streamSlowNoticeTimer) {
      window.clearTimeout(streamSlowNoticeTimer);
      streamSlowNoticeTimer = 0;
    }
  }

  function armStreamSlowNoticeTimer(): void {
    clearStreamSlowNoticeTimer();
    streamSlowNoticeTimer = window.setTimeout(() => {
      if (!activePort || streamFirstTokenReceived || activeToolCalls.size > 0 || pendingApprovalIds.size > 0) {
        return;
      }
      deps.ui.messagesNotice.show("模型响应较慢，可能正在思考，请稍候…", 0, { tag: STREAM_SLOW_NOTICE_TAG });
    }, STREAM_SLOW_NOTICE_MS);
  }

  function startStreamSlowNoticeTimer(): void {
    clearStreamRuntimeState();
    armStreamSlowNoticeTimer();
  }

  function handleFirstStreamToken(): void {
    if (streamFirstTokenReceived) {
      return;
    }
    streamFirstTokenReceived = true;
    clearStreamRuntimeState();
  }

  function clearStreamRuntimeState(): void {
    clearStreamSlowNoticeTimer();
    deps.ui.messagesNotice.clear(STREAM_SLOW_NOTICE_TAG);
  }

  function isStreaming(): boolean {
    return activePort !== null;
  }

  function hasPendingUserPrompt(): boolean {
    return activeUserPrompt !== "";
  }

  function stopSpeech(): void {
    speech.stop();
  }

  function closeImageViewer(opts?: { restoreFocus?: boolean }): void {
    messageArea.closeImageViewer?.(opts);
  }

  function resetStreamState(): void {
    const emitUnsettledFailure = activeTurnStarted && !activeTurnNotified;
    const endedTurnKind = activeTurnKind;
    const endedExpectedClipSignature = activeExpectedClipSignature;
    activeTurnStarted = false;
    activeTurnNotified = false;
    acceptanceEpoch += 1;
    cancelScrollFollow();
    invalidatePermissionRecovery();
    pendingRetryDraft = null;
    pendingSendOptions = null;
    userMessageEdit.cancel({ restoreFocus: false });
    speech.stop();
    abortAllVideoFrames();
    abortAllNoteTools();
    activeTurn?.discard();
    activeBranch?.session.restore();
    activeBranch = null;
    pendingToolMessages = [];
    activeTurnCapturedFrames = [];
    clearStreamRuntimeState();
    if (activePort) {
      try { activePort.disconnect(); } catch {}
      activePort = null;
    }
    activeTurn = null;
    activeUserPrompt = "";
    activeOutgoingPrompt = "";
    activeUserSlashSkill = undefined;
    activeUserInput = "";
    activeUserQuote = undefined;
    activeForceWebSearch = false;
    activeClearSummaryAnchorOnCommit = false;
    activeContextOverride = undefined;
    activeUserNode = null;
    activeUserImages = [];
    activeUserAttachments = [];
    activePreserveInputDraft = false;
    activeUserContextKey = "";
    activeTurnProviderId = "";
    activeTurnKind = "user";
    activeTurnTranscriptMode = undefined;
    activeTurnDanmakuDigest = null;
    activeTurnWasNativeVideo = false;
    lastResolvedTranscriptMode = null;
    activeExpectedClipSignature = "";
    activeToolCalls.clear();
    pendingApprovalIds.clear();
    activeToolGeneration = 0;
    sendInFlight = false;
    if (emitUnsettledFailure) {
      deps.onTurnFailed?.({
        error: "对话已中止",
        turnKind: endedTurnKind,
        expectedClipSignature: endedExpectedClipSignature
      });
    }
    resolveTurnSettles();
  }

  return {
    sendTurn,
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
    getActiveTurnDanmakuDigest: () => activeTurnDanmakuDigest,
    messageArea
  };
}
