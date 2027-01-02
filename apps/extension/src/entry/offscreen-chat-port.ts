import { bgFetchJson } from "../bilibili/bg-transport.js";
import { formatBiliChatPrompt } from "@biliscript/core/bilibili/chat-input";
import { fetchBiliCommentImage } from "../ai/comment-image-fetcher.js";
import { fetchHotCommentsResultJson } from "@biliscript/core/bilibili/hot-comments";
import { makeAbortedError } from "@biliscript/core/shared/error-helpers";
import { logInfo, shouldDebugLog } from "@biliscript/core/shared/logging";
import { GENERAL_MAIN_STREAM_ID } from "@biliscript/core/ai/conversation-types";
import type { GeneralHistorySource } from "@biliscript/core/ai/general-history-port";
import { generalSegmentAnchor, getMessageSegmentId, videoSegmentId } from "@biliscript/core/ai/general-stream";
import {
  createGeneralHistoryTools,
  createPersonalMemoryTool,
  precheckIndexedGeneralHistory
} from "@biliscript/core/ai/general-recall";
import { normalizePersonalMemories } from "@biliscript/core/settings/personal-memory";
import { safePostMessage, sendRuntimeMessagePromise } from "../shared/messaging.js";
import {
  resolveOffscreenPortContext,
  type OffscreenPortContextInput
} from "../core/offscreen-port-context.js";
import { detectSiteFromUrl, getSiteCapabilities, normalizeSiteId } from "@biliscript/reader/shared/site";
import { hasDanmakuContent, normalizeHotCommentsStatus, type DanmakuResult, type HotComment } from "@biliscript/core/shared/video-dto";
import { compactDanmakuDigest } from "@biliscript/core/shared/danmaku-digest";
import { isSummaryAnchorValidForMessages } from "@biliscript/core/ai/compaction";
import { isTextAttachmentPart } from "@biliscript/core/shared/text-attachments";
import {
  checkHostPermissionFromOffscreen,
  hostPermissionErrorMessage
} from "../core/host-permissions.js";
import { resolveNativeVideoRun } from "@biliscript/core/ai/youtube-native-video";
import {
  resolveWebSearchRuntime,
  SEARCH_NOT_CONFIGURED_NOTICE,
  type WebSearchRuntime
} from "../search/search-runtime.js";
import type {
  AiProvider,
  CapturedVideoFrame,
  ConversationSummaryAnchor,
  ImagePart,
  VideoFrameCaptureRequest
} from "@biliscript/core/ai/types";
import {
  isVideoFrameDetail,
  isVideoFrameQualityWarning,
  isVideoFrameResolution,
  normalizeVideoFrameResolution
} from "@biliscript/core/shared/video-frame-detail";
import type {
  ReadTranscriptRangeFn,
  ToolApprovalDecision,
  ToolApprovalRequest,
  ToolDescriptor,
  ToolLoopHotCommentsOutcome,
  ToolStatusPayload
} from "../ai/tool-loop.js";
import { createControlVideoPlayerToolDescriptor } from "../ai/player-control-tool.js";
import {
  isVideoPlayerControlResult,
  type VideoPlayerControlCommand,
  type VideoPlayerControlResult
} from "@biliscript/core/shared/video-player-control";
import {
  createManageVideoNotesToolDescriptor,
  MANAGE_VIDEO_NOTES_TOOL_NAME,
  type ManageVideoNotesExecutionRequest,
  type ManageVideoNotesExecutionResult
} from "../ai/manage-video-notes-tool.js";
import { isSteerResult, type ChatCompactHistoryResultEvent, type ChatPortMessage, type ChatTranscriptMode } from "../chat/protocol.js";
import { trackDiagnostic } from "../shared/diagnostics.js";
import { createBrowserTools, isBrowserScope } from "../browser/tools.js";
import { isChatMcpSelectionPayload } from "../chat/mcp-prefs.js";
import type {
  OffscreenChatMessage,
  OffscreenChatPortMessage,
  OffscreenCompactHistoryMessage,
  OffscreenCommunityFetchResultMessage,
  OffscreenPlayerControlResultMessage,
  OffscreenNoteToolResultMessage,
  OffscreenSteerResultMessage,
  OffscreenToolApprovalResultMessage,
  OffscreenVideoFrameResultMessage
} from "../shared/messaging-protocol.js";
import type {
  PatchConversationSummaryAnchorInput,
  PatchConversationSummaryAnchorResult
} from "../subtitle/idb-store.js";
import type { createSubtitleBodySlot } from "./offscreen-subtitle-slot.js";

const DEFAULT_STREAM_IDLE_TIMEOUT_MS = 90_000;
const STEER_REQUEST_TIMEOUT_MS = 5_000;

interface PostMessagePort {
  postMessage(message: unknown): void;
}

export interface OffscreenCrossVideoTools {
  descriptors: readonly ToolDescriptor<ToolStatusPayload>[];
  readTranscriptRange?: ReadTranscriptRangeFn;
  linkedVideoSections?: readonly string[];
}

export interface AttachOffscreenChatPortDeps {
  subtitleSlot: ReturnType<typeof createSubtitleBodySlot>;
  loadLadder: () => Promise<typeof import("../ai/ladder.js").runLadderChat>;
  withTask?: <T>(run: () => Promise<T>, options?: { keepalive?: boolean }) => Promise<T>;
  loadCompaction?: () => Promise<typeof import("../ai/ladder.js").runConversationCompaction>;
  patchSummaryAnchor?: (
    input: PatchConversationSummaryAnchorInput
  ) => Promise<PatchConversationSummaryAnchorResult>;
  resolveExtraTools?: (input: {
    msg: OffscreenChatMessage;
    provider: AiProvider;
    signal: AbortSignal;
    webSearchEnabled: boolean;
    webSearch?: WebSearchRuntime;
    onNotice?: (text: string) => void;
  }) => Promise<readonly ToolDescriptor<ToolStatusPayload>[]> | readonly ToolDescriptor<ToolStatusPayload>[];
  resolveCrossVideoTools?: (input: {
    msg: OffscreenChatMessage;
    provider: AiProvider;
    signal: AbortSignal;
    onNotice: (text: string) => void;
  }) => Promise<OffscreenCrossVideoTools> | OffscreenCrossVideoTools;
  streamIdleTimeoutMs?: number;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function isImagePart(value: unknown): value is ImagePart {
  return (
    isRecord(value) &&
    typeof value.mime === "string" &&
    value.mime.length > 0 &&
    typeof value.data === "string" &&
    value.data.length > 0
  );
}

function isCapturedVideoFrame(value: unknown): value is CapturedVideoFrame {
  return (
    isRecord(value) &&
    isImagePart(value.image) &&
    typeof value.currentTime === "number" &&
    Number.isFinite(value.currentTime) &&
    (value.targetTime === undefined || (typeof value.targetTime === "number" && Number.isFinite(value.targetTime))) &&
    (value.anchorTime === undefined || (typeof value.anchorTime === "number" && Number.isFinite(value.anchorTime))) &&
    (value.detail === undefined || isVideoFrameDetail(value.detail)) &&
    (value.sourceResolution === undefined || isVideoFrameResolution(value.sourceResolution)) &&
    (value.outputResolution === undefined || isVideoFrameResolution(value.outputResolution)) &&
    (value.qualityWarning === undefined || isVideoFrameQualityWarning(value.qualityWarning))
  );
}

function isNativeVideoContextPayload(value: unknown): boolean {
  if (!isRecord(value)) {
    return false;
  }
  return (
    typeof value.enabled === "boolean" &&
    typeof value.videoUrl === "string" &&
    (value.durationSeconds === undefined ||
      (typeof value.durationSeconds === "number" && Number.isFinite(value.durationSeconds))) &&
    (value.mode === undefined || value.mode === "STATIC" || value.mode === "AGENTIC") &&
    (value.mediaResolution === undefined ||
      value.mediaResolution === "MEDIA_RESOLUTION_LOW" ||
      value.mediaResolution === "MEDIA_RESOLUTION_MEDIUM" ||
      value.mediaResolution === "MEDIA_RESOLUTION_HIGH")
  );
}

function isInteractionAnchorPayload(value: unknown): boolean {
  return (
    isRecord(value) &&
    value.kind === "explain-selection" &&
    typeof value.from === "number" &&
    Number.isFinite(value.from) &&
    (value.lineContent === undefined || typeof value.lineContent === "string") &&
    (value.selection === undefined || typeof value.selection === "string")
  );
}

function isOffscreenChatMessage(raw: Record<string, unknown>): raw is OffscreenChatMessage {
  return (
    raw.action === "chat" &&
    (raw.supportsSteering === undefined || typeof raw.supportsSteering === "boolean") &&
    (raw.biliVideos === undefined || (raw.turnKind === "user" && Array.isArray(raw.biliVideos) &&
      raw.biliVideos.every(value => typeof value === "string"))) &&
    (raw.excludedBiliArticles === undefined || (Array.isArray(raw.excludedBiliArticles) &&
      raw.excludedBiliArticles.every(value => typeof value === "string"))) &&
    (raw.context === undefined || isRecord(raw.context)) &&
    (raw.history === undefined || Array.isArray(raw.history)) &&
    (raw.prompt === undefined || typeof raw.prompt === "string") &&
    (raw.providerId === undefined || typeof raw.providerId === "string") &&
    (raw.model === undefined || typeof raw.model === "string") &&
    (raw.conversationId === undefined || typeof raw.conversationId === "string") &&
    (raw.activeSegmentId === undefined || typeof raw.activeSegmentId === "string") &&
    (raw.generalUserText === undefined || typeof raw.generalUserText === "string") &&
    (raw.videoContextRemoved === undefined || typeof raw.videoContextRemoved === "boolean") &&
    (raw.turnKind === undefined ||
      raw.turnKind === "user" ||
      raw.turnKind === "player-ai" ||
      raw.turnKind === "video-note") &&
    (raw.transcriptMode === undefined ||
      raw.transcriptMode === "full" ||
      raw.transcriptMode === "hybrid") &&
    (raw.webSearchEnabled === undefined || typeof raw.webSearchEnabled === "boolean") &&
    (raw.videoFrameToolEnabled === undefined || typeof raw.videoFrameToolEnabled === "boolean") &&
    (raw.playerControlToolEnabled === undefined || typeof raw.playerControlToolEnabled === "boolean") &&
    (raw.playbackCursorSeconds === undefined ||
      (typeof raw.playbackCursorSeconds === "number" && Number.isFinite(raw.playbackCursorSeconds))) &&
    (raw.sessionApprovedTools === undefined ||
      (Array.isArray(raw.sessionApprovedTools) && raw.sessionApprovedTools.every((item) => typeof item === "string"))) &&
    (raw.browserScope === undefined || isBrowserScope(raw.browserScope)) &&
    (raw.mcpSelection === undefined || isChatMcpSelectionPayload(raw.mcpSelection)) &&
    (raw.noteExportTarget === undefined ||
      raw.noteExportTarget === "download" ||
      raw.noteExportTarget === "obsidian") &&
    (raw.noteDownloadSubdir === undefined || typeof raw.noteDownloadSubdir === "string") &&
    (raw.images === undefined || (Array.isArray(raw.images) && raw.images.every(isImagePart))) &&
    (raw.attachments === undefined || (Array.isArray(raw.attachments) && raw.attachments.every(isTextAttachmentPart))) &&
    (raw.interactionAnchor === undefined || isInteractionAnchorPayload(raw.interactionAnchor)) &&
    (raw.nativeVideo === undefined || isNativeVideoContextPayload(raw.nativeVideo))
  );
}

function parseOffscreenChatPortMessage(raw: unknown): OffscreenChatPortMessage | null {
  if (!isRecord(raw) || typeof raw.action !== "string") {
    return null;
  }
  switch (raw.action) {
    case "browser-disable":
      return { action: "browser-disable" };
    case "stop":
      return { action: "stop" };
    case "steer-result":
      return isSteerResult(raw) ? raw : null;
    case "cost-guard-confirm":
      return {
        action: "cost-guard-confirm",
        ...(typeof raw.ok === "boolean" ? { ok: raw.ok } : {})
      };
    case "video-frame-result": {
      if (typeof raw.requestId !== "string") {
        return null;
      }
      const frames =
        Array.isArray(raw.frames) && raw.frames.every(isCapturedVideoFrame)
          ? raw.frames
          : undefined;
      const image = isImagePart(raw.image) ? raw.image : undefined;
      const detail = isVideoFrameDetail(raw.detail) ? raw.detail : undefined;
      const sourceResolution = normalizeVideoFrameResolution(raw.sourceResolution);
      const outputResolution = normalizeVideoFrameResolution(raw.outputResolution);
      const qualityWarning = isVideoFrameQualityWarning(raw.qualityWarning)
        ? raw.qualityWarning
        : undefined;
      const result: OffscreenVideoFrameResultMessage = {
        action: "video-frame-result",
        requestId: raw.requestId,
        ...(image ? { image } : {}),
        ...(typeof raw.currentTime === "number" ? { currentTime: raw.currentTime } : {}),
        ...(detail ? { detail } : {}),
        ...(sourceResolution ? { sourceResolution } : {}),
        ...(outputResolution ? { outputResolution } : {}),
        ...(qualityWarning ? { qualityWarning } : {}),
        ...(frames ? { frames } : {}),
        ...(typeof raw.error === "string" ? { error: raw.error } : {})
      };
      return result;
    }
    case "tool-approval-result": {
      if (
        typeof raw.requestId !== "string" ||
        (raw.decision !== "allow" && raw.decision !== "allow-session" && raw.decision !== "deny")
      ) {
        return null;
      }
      const approvalResult: OffscreenToolApprovalResultMessage = {
        action: "tool-approval-result",
        requestId: raw.requestId,
        decision: raw.decision
      };
      return approvalResult;
    }
    case "player-control-result": {
      if (typeof raw.requestId !== "string" || !isVideoPlayerControlResult(raw.result)) {
        return null;
      }
      const controlResult: OffscreenPlayerControlResultMessage = {
        action: "player-control-result",
        requestId: raw.requestId,
        result: raw.result
      };
      return controlResult;
    }
    case "note-tool-result": {
      if (typeof raw.requestId !== "string" || typeof raw.ok !== "boolean") {
        return null;
      }
      const noteResult: OffscreenNoteToolResultMessage = {
        action: "note-tool-result",
        requestId: raw.requestId,
        ok: raw.ok,
        ...(typeof raw.content === "string" ? { content: raw.content } : {}),
        ...(typeof raw.meta === "string" ? { meta: raw.meta } : {}),
        ...(typeof raw.resultCount === "number" && Number.isFinite(raw.resultCount)
          ? { resultCount: raw.resultCount }
          : {}),
        ...(typeof raw.error === "string" ? { error: raw.error } : {})
      };
      return noteResult;
    }
    case "community-fetch-result": {
      if (typeof raw.requestId !== "string") {
        return null;
      }
      const error = typeof raw.error === "string" && raw.error.trim() ? raw.error.trim() : undefined;
      if (raw.kind === "danmaku") {
        const rawDigest = compactDanmakuDigest(raw.digest);
        const status = raw.status === "fetch_failed" || error ? "fetch_failed" : rawDigest ? "present" : "empty";
        return {
          action: "community-fetch-result",
          requestId: raw.requestId,
          kind: "danmaku",
          digest: status === "present" ? rawDigest : null,
          status,
          ...(error ? { error } : {})
        };
      }
      if (raw.kind !== "hot-comments") {
        return null;
      }
      const comments = Array.isArray(raw.comments)
        ? raw.comments.filter((item): item is HotComment => isRecord(item) && typeof item.message === "string")
        : [];
      return {
        action: "community-fetch-result",
        requestId: raw.requestId,
        kind: "hot-comments",
        comments,
        status: normalizeHotCommentsStatus(raw.status, comments, error),
        ...(error ? { error } : {}),
        ...(raw.disabled === true ? { disabled: true } : {})
      };
    }
    case "compact-history": {
      if (raw.mode !== "manual" && raw.mode !== "background") return null;
      const history = Array.isArray(raw.history) && raw.history.every(item =>
        isRecord(item) && typeof item.content === "string" &&
        (item.role === "user" || item.role === "assistant" || item.role === "tool")
      ) ? raw.history : [];
      const segmentId = raw.conversationId === GENERAL_MAIN_STREAM_ID && typeof raw.segmentId === "string"
        ? raw.segmentId.trim() : "";
      if (raw.conversationId === GENERAL_MAIN_STREAM_ID && (!segmentId ||
          history.some(item => getMessageSegmentId(item) !== segmentId))) return null;
      return {
        action: "compact-history",
        ...(segmentId ? { segmentId } : {}),
        conversationId: typeof raw.conversationId === "string" ? raw.conversationId : "",
        ...(typeof raw.providerId === "string" ? { providerId: raw.providerId } : {}),
        ...(typeof raw.model === "string" ? { model: raw.model } : {}),
        mode: raw.mode,
        history,
        ...(isSummaryAnchorValidForMessages(history, raw.summaryAnchor) ? { summaryAnchor: raw.summaryAnchor } : {})
      };
    }
    case "chat":
      return isOffscreenChatMessage(raw) ? raw : null;
    default:
      return null;
  }
}

async function loadGeneralAnchor(segmentId: string, history: OffscreenCompactHistoryMessage["history"]) {
  const response = await sendRuntimeMessagePromise({
    type: "subtitle-cache", op: "get-general-segment-anchor", segmentId
  }).catch(() => null);
  const anchor = response?.ok && "summaryAnchor" in response ? response.summaryAnchor : null;
  return generalSegmentAnchor(history, segmentId, anchor);
}

const generalHistory: GeneralHistorySource = {
  async read(keys) {
    const response = await sendRuntimeMessagePromise({ type: "subtitle-cache", op: "read-general-index", keys });
    if (!response?.ok || !("entries" in response)) throw new Error("读取对话索引失败");
    return response.entries;
  },
  async messages(query) {
    const response = await sendRuntimeMessagePromise({ type: "subtitle-cache", op: "read-general-messages", query });
    if (!response?.ok || !("rows" in response)) throw new Error("读取对话原文失败");
    return response.rows;
  },
  async repair(sequences) {
    const response = await sendRuntimeMessagePromise({ type: "subtitle-cache", op: "repair-general-index", sequences });
    if (!response?.ok) throw new Error("修复对话索引失败");
  }
};

async function defaultPatchSummaryAnchorViaBackground(
  input: PatchConversationSummaryAnchorInput
): Promise<PatchConversationSummaryAnchorResult> {
  const resp = await sendRuntimeMessagePromise({
    type: "subtitle-cache",
    op: "patch-conversation-summary-anchor",
    id: input.id,
    ...(input.segmentId ? { segmentId: input.segmentId } : {}),
    summaryAnchor: input.summaryAnchor,
    ...(input.expectedCoveredMessageIds
      ? { expectedCoveredMessageIds: [...input.expectedCoveredMessageIds] }
      : {}),
    ...(input.expectedBoundaryContent !== undefined
      ? { expectedBoundaryContent: input.expectedBoundaryContent }
      : {})
  });
  if (!resp?.ok || !("updated" in resp)) {
    return { updated: false };
  }
  if (resp.updated) {
    return {
      updated: true,
      summaryAnchor: resp.summaryAnchor ?? input.summaryAnchor
    };
  }
  return {
    updated: false,
    ...(resp.summaryAnchor ? { summaryAnchor: resp.summaryAnchor } : {})
  };
}

function withCachedContextKey<T extends ChatPortMessage>(
  port: PostMessagePort,
  contextKey: string,
  getTranscriptMode?: () => ChatTranscriptMode | undefined,
  includeCachedContextKey = true,
  onPost?: (data: T) => void
) {
  return {
    postMessage: (data: T): void => {
      onPost?.(data);
      const transcriptMode =
        data.type === "done" || data.type === "stopped" ? getTranscriptMode?.() : undefined;
      safePostMessage(port, {
        ...data,
        ...(includeCachedContextKey && contextKey ? { cachedContextKey: contextKey } : {}),
        ...(transcriptMode ? { transcriptMode } : {})
      });
    }
  };
}

type AuthorizedAiProviderResult =
  | { ok: true; provider: AiProvider; apiKey: string }
  | { ok: false; stale?: true; error: string };

export async function resolveAuthorizedAiProvider(input: {
  providerId?: string;
  model?: string;
  sessionId?: string;
  isStillCurrent?: () => boolean;
}): Promise<AuthorizedAiProviderResult> {
  const resp = await sendRuntimeMessagePromise({
    type: "resolve-ai-provider",
    ...(input.providerId !== undefined ? { providerId: input.providerId } : {})
  });
  if (input.isStillCurrent && !input.isStillCurrent()) {
    return { ok: false, stale: true, error: "" };
  }
  if (!resp?.ok) {
    return { ok: false, error: resp?.error || "解析 AI 平台配置失败" };
  }
  if (!resp.provider) {
    return { ok: false, error: "解析 AI 平台配置失败" };
  }
  const permission = await checkHostPermissionFromOffscreen(resp.provider.baseUrl);
  if (input.isStillCurrent && !input.isStillCurrent()) {
    return { ok: false, stale: true, error: "" };
  }
  if (!permission.granted) {
    return {
      ok: false,
      error: hostPermissionErrorMessage(permission.status)
    };
  }
  const apiKey = String(resp.apiKey || "").trim();
  return {
    ok: true,
    apiKey,
    provider: {
      ...resp.provider,
      apiKey,
      ...(input.model ? { model: String(input.model) } : {}),
      ...(input.sessionId ? { sessionId: String(input.sessionId) } : {})
    }
  };
}

interface PendingCostGuard {
  resolve: (value: boolean) => void;
  generation: number;
}

interface PendingPortEntry<TResult> {
  requestId: string;
  generation: number;
  port: PostMessagePort;
  resolve: (value: TResult) => void;
  reject: (error: Error) => void;
}

type PendingResolveOutcome<TResult> =
  | { ok: true; value: TResult }
  | { ok: false; error: Error };

interface PendingChannelHooks {
  isCurrent: (generation: number) => boolean;
  acquireIdlePause: (generation: number) => void;
  releaseIdlePause: (generation: number, port: PostMessagePort) => void;
  armIdleTimeout: (generation: number, port: PostMessagePort) => void;
}

interface PendingPortChannelConfig<TResult, TMsg extends { requestId: string }> {
  mode: "single" | "concurrent";
  cancelType:
    | null
    | "video-frame-cancel"
    | "tool-approval-cancel"
    | "player-control-cancel"
    | "note-tool-cancel"
    | "community-fetch-cancel";
  pauseIdle?: boolean;
  armIdleOnResolve?: boolean;
  makeUnavailableError: () => Error;
  makeAbortError: () => Error;
  makeStaleError?: () => Error;
  parseResult: (msg: TMsg) => PendingResolveOutcome<TResult>;
}

class PendingPortChannel<TResult, TMsg extends { requestId: string }> {
  private readonly entries = new Map<string, PendingPortEntry<TResult>>();
  private readonly config: PendingPortChannelConfig<TResult, TMsg>;
  private readonly hooks: PendingChannelHooks;

  constructor(
    config: PendingPortChannelConfig<TResult, TMsg>,
    hooks: PendingChannelHooks
  ) {
    this.config = config;
    this.hooks = hooks;
  }

  request(
    generation: number,
    targetPort: PostMessagePort,
    requestId: string,
    payload: Record<string, unknown>
  ): Promise<TResult> {
    return new Promise<TResult>((resolve, reject) => {
      if (
        !this.hooks.isCurrent(generation) ||
        (this.config.mode === "single" && this.entries.size > 0)
      ) {
        reject(this.config.makeUnavailableError());
        return;
      }
      if (this.config.pauseIdle) {
        this.hooks.acquireIdlePause(generation);
      }
      this.entries.set(requestId, {
        requestId,
        generation,
        port: targetPort,
        resolve,
        reject
      });
      try {
        targetPort.postMessage(payload);
      } catch (error) {
        this.entries.delete(requestId);
        if (this.config.pauseIdle) {
          this.hooks.releaseIdlePause(generation, targetPort);
        }
        reject(error instanceof Error ? error : new Error(String(error)));
      }
    });
  }

  resolve(msg: TMsg): void {
    const pending = this.entries.get(msg.requestId);
    if (!pending) {
      return;
    }
    this.entries.delete(msg.requestId);
    if (!this.hooks.isCurrent(pending.generation)) {
      pending.reject((this.config.makeStaleError ?? this.config.makeAbortError)());
      return;
    }
    if (this.config.pauseIdle) {
      this.hooks.releaseIdlePause(pending.generation, pending.port);
    } else if (this.config.armIdleOnResolve) {
      this.hooks.armIdleTimeout(pending.generation, pending.port);
    }
    const outcome = this.config.parseResult(msg);
    if (outcome.ok) {
      pending.resolve(outcome.value);
    } else {
      pending.reject(outcome.error);
    }
  }

  abortAll(): void {
    if (this.entries.size === 0) {
      return;
    }
    const pendingList = [...this.entries.values()];
    this.entries.clear();
    for (const pending of pendingList) {
      if (this.config.cancelType) {
        safePostMessage(pending.port, {
          type: this.config.cancelType,
          requestId: pending.requestId
        });
      }
      pending.reject(this.config.makeAbortError());
    }
  }
}

type TurnAbortReason = "user-stop" | "disconnect" | "superseded" | "idle-timeout";

interface ActiveTurnMeta {
  generation: number;
  controller: AbortController;
  abortReason: TurnAbortReason | null;
  cancelRequestedAt: number | null;
}

interface TurnHandle {
  readonly generation: number;
  readonly signal: AbortSignal;
  isCurrent(): boolean;
  getAbortReason(): TurnAbortReason | null;
  getCancelRequestedAt(): number | null;
  armIdleTimeout(targetPort: PostMessagePort): void;
  pauseIdleTimeout(): void;
  askCostGuard(targetPort: PostMessagePort, message: string): Promise<boolean>;
  takeSteers(targetPort: PostMessagePort): Promise<string[]>;
  requestVideoFrame(
    targetPort: PostMessagePort,
    request?: VideoFrameCaptureRequest
  ): Promise<CapturedVideoFrame | CapturedVideoFrame[]>;
  requestToolApproval(
    targetPort: PostMessagePort,
    request: ToolApprovalRequest
  ): Promise<ToolApprovalDecision>;
  requestPlayerControl(
    targetPort: PostMessagePort,
    command: VideoPlayerControlCommand
  ): Promise<VideoPlayerControlResult>;
  requestNoteTool(
    targetPort: PostMessagePort,
    request: ManageVideoNotesExecutionRequest
  ): Promise<ManageVideoNotesExecutionResult>;
  requestCommunityFetch(
    targetPort: PostMessagePort,
    request: {
      kind: "hot-comments" | "danmaku";
      videoId?: string;
      cid?: string;
      durationSeconds?: number;
      authorMid?: string;
      limit?: number;
    }
  ): Promise<OffscreenCommunityFetchResultMessage>;
  finish(): void;
}

function buildVideoFrameRequestFields(request?: VideoFrameCaptureRequest): Record<string, unknown> {
  if (typeof request === "number") {
    return { targetTime: request };
  }
  if (request !== undefined && "times" in request) {
    return {
      ...(request.times.length > 0 ? { targetTime: request.times[0] } : {}),
      times: [...request.times],
      ...(request.spanSeconds !== undefined ? { spanSeconds: request.spanSeconds } : {}),
      ...(request.maxFrames !== undefined ? { maxFrames: request.maxFrames } : {}),
      ...(request.detail !== undefined ? { detail: request.detail } : {}),
      ...(request.sheetMode !== undefined ? { sheetMode: request.sheetMode } : {})
    };
  }
  if (request !== undefined && request.detail !== undefined) {
    return { detail: request.detail };
  }
  return {};
}

function parseVideoFrameResult(
  msg: OffscreenVideoFrameResultMessage
): PendingResolveOutcome<CapturedVideoFrame | CapturedVideoFrame[]> {
  if (msg.error) {
    return { ok: false, error: new Error(msg.error) };
  }
  if (
    Array.isArray(msg.frames) &&
    msg.frames.every((frame) => frame.image?.mime && frame.image.data && Number.isFinite(frame.currentTime))
  ) {
    return { ok: true, value: msg.frames };
  }
  if (
    msg.image?.mime &&
    msg.image.data &&
    typeof msg.currentTime === "number" &&
    Number.isFinite(msg.currentTime)
  ) {
    return {
      ok: true,
      value: {
        image: msg.image,
        currentTime: msg.currentTime,
        ...(msg.detail !== undefined ? { detail: msg.detail } : {}),
        ...(msg.sourceResolution !== undefined ? { sourceResolution: msg.sourceResolution } : {}),
        ...(msg.outputResolution !== undefined ? { outputResolution: msg.outputResolution } : {}),
        ...(msg.qualityWarning !== undefined ? { qualityWarning: msg.qualityWarning } : {})
      }
    };
  }
  return { ok: false, error: new Error("截图回执缺少图片或播放时间") };
}

export class TurnSession {
  private readonly streamIdleTimeoutMs: number;
  private generationSeq = 0;
  private activeTurn: ActiveTurnMeta | null = null;
  private pendingCostGuard: PendingCostGuard | null = null;
  private requestSeq = 0;
  private idleTimeoutId: ReturnType<typeof setTimeout> | null = null;
  private idleTimeoutGeneration = 0;
  private idlePauseCount = 0;
  private readonly steerChannel: PendingPortChannel<string[], OffscreenSteerResultMessage>;
  private readonly videoFrameChannel: PendingPortChannel<
    CapturedVideoFrame | CapturedVideoFrame[],
    OffscreenVideoFrameResultMessage
  >;
  private readonly toolApprovalChannel: PendingPortChannel<
    ToolApprovalDecision,
    OffscreenToolApprovalResultMessage
  >;
  private readonly playerControlChannel: PendingPortChannel<
    VideoPlayerControlResult,
    OffscreenPlayerControlResultMessage
  >;
  private readonly noteToolChannel: PendingPortChannel<
    ManageVideoNotesExecutionResult,
    OffscreenNoteToolResultMessage
  >;
  private readonly communityFetchChannel: PendingPortChannel<
    OffscreenCommunityFetchResultMessage,
    OffscreenCommunityFetchResultMessage
  >;
  private readonly channels: readonly { abortAll(): void }[];

  constructor(streamIdleTimeoutMs = DEFAULT_STREAM_IDLE_TIMEOUT_MS) {
    this.streamIdleTimeoutMs = streamIdleTimeoutMs;
    const hooks: PendingChannelHooks = {
      isCurrent: (generation) => this.isCurrent(generation),
      acquireIdlePause: (generation) => this.acquireIdlePause(generation),
      releaseIdlePause: (generation, port) => this.releaseIdlePause(generation, port),
      armIdleTimeout: (generation, port) => this.armIdleTimeout(generation, port)
    };
    this.steerChannel = new PendingPortChannel(
      {
        mode: "single",
        cancelType: null,
        makeUnavailableError: makeAbortedError,
        makeAbortError: makeAbortedError,
        parseResult: (msg) => ({ ok: true, value: msg.prompts })
      },
      hooks
    );
    this.videoFrameChannel = new PendingPortChannel(
      {
        mode: "single",
        cancelType: "video-frame-cancel",
        makeUnavailableError: () => new Error("当前无法发起截图请求"),
        makeAbortError: () => new Error("截图请求已中止"),
        makeStaleError: () => new Error("截图请求已过期"),
        parseResult: parseVideoFrameResult
      },
      hooks
    );
    this.toolApprovalChannel = new PendingPortChannel(
      {
        mode: "single",
        cancelType: "tool-approval-cancel",
        pauseIdle: true,
        makeUnavailableError: () => new Error("当前无法发起工具审批请求"),
        makeAbortError: makeAbortedError,
        parseResult: (msg) => ({ ok: true, value: msg.decision })
      },
      hooks
    );
    this.playerControlChannel = new PendingPortChannel(
      {
        mode: "concurrent",
        cancelType: "player-control-cancel",
        armIdleOnResolve: true,
        makeUnavailableError: makeAbortedError,
        makeAbortError: makeAbortedError,
        parseResult: (msg) => ({ ok: true, value: msg.result })
      },
      hooks
    );
    this.noteToolChannel = new PendingPortChannel(
      {
        mode: "concurrent",
        cancelType: "note-tool-cancel",
        pauseIdle: true,
        makeUnavailableError: makeAbortedError,
        makeAbortError: makeAbortedError,
        parseResult: (msg) => ({
          ok: true,
          value: {
            ok: msg.ok,
            content: typeof msg.content === "string" ? msg.content : msg.error || (msg.ok ? "已完成" : "执行失败"),
            ...(msg.meta !== undefined ? { meta: msg.meta } : {}),
            ...(msg.resultCount !== undefined ? { resultCount: msg.resultCount } : {}),
            ...(msg.error !== undefined ? { error: msg.error } : {})
          }
        })
      },
      hooks
    );
    this.communityFetchChannel = new PendingPortChannel<
      OffscreenCommunityFetchResultMessage,
      OffscreenCommunityFetchResultMessage
    >(
      {
        mode: "concurrent",
        cancelType: "community-fetch-cancel",
        armIdleOnResolve: true,
        makeUnavailableError: () => new Error("当前无法向宿主页面拉取社区内容"),
        makeAbortError: makeAbortedError,
        parseResult: (msg) => ({ ok: true, value: msg })
      },
      hooks
    );
    this.channels = [
      this.steerChannel,
      this.videoFrameChannel,
      this.toolApprovalChannel,
      this.playerControlChannel,
      this.noteToolChannel,
      this.communityFetchChannel
    ];
  }

  begin(): TurnHandle {
    this.abort("superseded");
    const generation = ++this.generationSeq;
    const controller = new AbortController();
    const meta: ActiveTurnMeta = {
      generation,
      controller,
      abortReason: null,
      cancelRequestedAt: null
    };
    this.activeTurn = meta;
    return {
      generation,
      signal: controller.signal,
      isCurrent: () => this.isCurrent(generation),
      getAbortReason: () => meta.abortReason,
      getCancelRequestedAt: () => meta.cancelRequestedAt,
      armIdleTimeout: (targetPort) => this.armIdleTimeout(generation, targetPort),
      pauseIdleTimeout: () => this.pauseIdleTimeout(generation),
      askCostGuard: (targetPort, message) => this.askCostGuard(generation, targetPort, message),
      takeSteers: (targetPort) => this.takeSteers(generation, targetPort),
      requestVideoFrame: (targetPort, request) => this.requestVideoFrame(generation, targetPort, request),
      requestToolApproval: (targetPort, request) => this.requestToolApproval(generation, targetPort, request),
      requestPlayerControl: (targetPort, command) => this.requestPlayerControl(generation, targetPort, command),
      requestNoteTool: (targetPort, request) => this.requestNoteTool(generation, targetPort, request),
      requestCommunityFetch: (targetPort, request) => this.requestCommunityFetch(generation, targetPort, request),
      finish: () => this.finish(generation)
    };
  }

  isCurrent(generation: number): boolean {
    return (
      this.activeTurn !== null &&
      generation === this.activeTurn.generation &&
      !this.activeTurn.controller.signal.aborted
    );
  }

  abort(reason: TurnAbortReason = "user-stop"): void {
    if (this.pendingCostGuard) {
      const resolve = this.pendingCostGuard.resolve;
      this.pendingCostGuard = null;
      resolve(false);
    }
    for (const channel of this.channels) {
      channel.abortAll();
    }
    if (this.activeTurn) {
      if (this.activeTurn.cancelRequestedAt === null) {
        this.activeTurn.cancelRequestedAt = Date.now();
        this.activeTurn.abortReason = reason;
      }
      if (!this.activeTurn.controller.signal.aborted) {
        this.activeTurn.controller.abort();
      }
      this.activeTurn = null;
    }
    this.idlePauseCount = 0;
    this.clearIdleTimeout();
  }

  armIdleTimeout(generation: number, targetPort: PostMessagePort): void {
    if (!this.isCurrent(generation) || this.idlePauseCount > 0) {
      return;
    }
    this.clearIdleTimeout(generation);
    this.idleTimeoutGeneration = generation;
    this.idleTimeoutId = setTimeout(() => {
      if (this.isCurrent(generation)) {
        this.abort("idle-timeout");
        targetPort.postMessage({
          type: "error",
          error: "请求超时（90 秒未返回任何数据），已自动中断"
        });
      }
    }, this.streamIdleTimeoutMs);
  }

  pauseIdleTimeout(generation?: number): void {
    this.clearIdleTimeout(generation);
  }

  private clearIdleTimeout(generation?: number): void {
    if (generation !== undefined && generation !== this.idleTimeoutGeneration) {
      return;
    }
    if (this.idleTimeoutId) {
      clearTimeout(this.idleTimeoutId);
      this.idleTimeoutId = null;
    }
    this.idleTimeoutGeneration = 0;
  }

  private acquireIdlePause(generation: number): void {
    if (!this.isCurrent(generation)) {
      return;
    }
    this.idlePauseCount += 1;
    this.clearIdleTimeout(generation);
  }

  private releaseIdlePause(generation: number, targetPort: PostMessagePort): void {
    if (this.activeTurn?.generation !== generation) {
      return;
    }
    this.idlePauseCount = Math.max(0, this.idlePauseCount - 1);
    if (this.idlePauseCount === 0) {
      this.armIdleTimeout(generation, targetPort);
    }
  }

  askCostGuard(generation: number, targetPort: PostMessagePort, message: string): Promise<boolean> {
    return new Promise<boolean>((resolve) => {
      this.pendingCostGuard = { resolve, generation };
      targetPort.postMessage({ type: "cost-guard", data: { message } });
    });
  }

  resolveCostGuard(ok: boolean): void {
    if (!this.pendingCostGuard) {
      return;
    }
    const { resolve, generation } = this.pendingCostGuard;
    this.pendingCostGuard = null;
    resolve(this.activeTurn?.generation === generation ? ok : false);
  }

  private async takeSteers(generation: number, targetPort: PostMessagePort): Promise<string[]> {
    const requestId = `steer-${generation}-${++this.requestSeq}`;
    const timeout = setTimeout(() => {
      this.steerChannel.resolve({ action: "steer-result", requestId, prompts: [] });
    }, STEER_REQUEST_TIMEOUT_MS);
    try {
      const prompts = await this.steerChannel.request(generation, targetPort, requestId, {
        type: "steer-request",
        requestId,
        expiresAt: Date.now() + STEER_REQUEST_TIMEOUT_MS
      } satisfies ChatPortMessage);
      if (prompts.length) {
        targetPort.postMessage({
          type: "steer-accepted",
          requestId,
          messages: prompts.map(content => ({ id: crypto.randomUUID(), content, createdAt: Date.now() }))
        } satisfies ChatPortMessage);
      }
      return prompts;
    } finally {
      clearTimeout(timeout);
    }
  }

  resolveSteers(msg: OffscreenSteerResultMessage): void {
    this.steerChannel.resolve(msg);
  }

  requestVideoFrame(
    generation: number,
    targetPort: PostMessagePort,
    request?: VideoFrameCaptureRequest
  ): Promise<CapturedVideoFrame | CapturedVideoFrame[]> {
    const requestId = `video-frame-${generation}-${Date.now()}`;
    return this.videoFrameChannel.request(generation, targetPort, requestId, {
      type: "video-frame-request",
      requestId,
      ...buildVideoFrameRequestFields(request)
    });
  }

  resolveVideoFrame(msg: OffscreenVideoFrameResultMessage): void {
    this.videoFrameChannel.resolve(msg);
  }

  requestToolApproval(
    generation: number,
    targetPort: PostMessagePort,
    request: ToolApprovalRequest
  ): Promise<ToolApprovalDecision> {
    return this.toolApprovalChannel.request(generation, targetPort, request.requestId, {
      type: "tool-approval-request",
      ...request
    });
  }

  resolveToolApproval(msg: OffscreenToolApprovalResultMessage): void {
    this.toolApprovalChannel.resolve(msg);
  }

  requestPlayerControl(
    generation: number,
    targetPort: PostMessagePort,
    command: VideoPlayerControlCommand
  ): Promise<VideoPlayerControlResult> {
    const requestId = `player-control-${generation}-${++this.requestSeq}-${Date.now()}`;
    return this.playerControlChannel.request(generation, targetPort, requestId, {
      type: "player-control-request",
      requestId,
      command
    });
  }

  resolvePlayerControl(msg: OffscreenPlayerControlResultMessage): void {
    this.playerControlChannel.resolve(msg);
  }

  requestNoteTool(
    generation: number,
    targetPort: PostMessagePort,
    request: ManageVideoNotesExecutionRequest
  ): Promise<ManageVideoNotesExecutionResult> {
    const requestId = `note-tool-${generation}-${++this.requestSeq}`;
    return this.noteToolChannel.request(generation, targetPort, requestId, {
      type: "note-tool-request",
      requestId,
      action: request.action,
      ...(request.text !== undefined ? { text: request.text } : {}),
      ...(request.timestamp !== undefined ? { timestamp: request.timestamp } : {}),
      ...(request.source !== undefined ? { source: request.source } : {}),
      ...(request.heading !== undefined ? { heading: request.heading } : {}),
      ...(request.content !== undefined ? { content: request.content } : {}),
      ...(request.target !== undefined ? { target: request.target } : {})
    });
  }

  resolveNoteTool(msg: OffscreenNoteToolResultMessage): void {
    this.noteToolChannel.resolve(msg);
  }

  requestCommunityFetch(
    generation: number,
    targetPort: PostMessagePort,
    request: {
      kind: "hot-comments" | "danmaku";
      videoId?: string;
      cid?: string;
      durationSeconds?: number;
      authorMid?: string;
      limit?: number;
    }
  ): Promise<OffscreenCommunityFetchResultMessage> {
    const requestId = `community-fetch-${generation}-${++this.requestSeq}`;
    return this.communityFetchChannel.request(generation, targetPort, requestId, {
      type: "community-fetch-request",
      requestId,
      ...request
    });
  }

  resolveCommunityFetch(msg: OffscreenCommunityFetchResultMessage): void {
    this.communityFetchChannel.resolve(msg);
  }

  private finish(generation: number): void {
    this.clearIdleTimeout(generation);
    if (this.activeTurn?.generation === generation) {
      this.idlePauseCount = 0;
      this.activeTurn = null;
    }
  }
}

export function attachOffscreenChatPort(
  input: OffscreenPortContextInput,
  deps: AttachOffscreenChatPortDeps
): void {
  const ctx = resolveOffscreenPortContext(input);
  const handler = createOffscreenChatHandler(
    { postMessage: (message) => { ctx.post(message); } },
    deps
  );
  ctx.port.onMessage.addListener(handler.receive);
  ctx.onCleanup(() => {
    try {
      ctx.port.onMessage.removeListener(handler.receive);
    } catch {
    }
    handler.disconnect();
  });
}

export function createOffscreenChatHandler(port: PostMessagePort, deps: AttachOffscreenChatPortDeps) {
  const session = new TurnSession(deps.streamIdleTimeoutMs);
  let activeBrowser: ReturnType<typeof createBrowserTools> | undefined;

  const postCompactHistoryFailure = (conversationId: string): void => {
    safePostMessage(port, {
      type: "compact-history-result",
      conversationId,
      ok: false
    } satisfies ChatCompactHistoryResultEvent);
  };

  const patchAnchor = deps.patchSummaryAnchor ?? defaultPatchSummaryAnchorViaBackground;

  async function saveSummary(
    conversationId: string, history: OffscreenCompactHistoryMessage["history"], summaryAnchor: ConversationSummaryAnchor,
    segmentId?: string
  ): Promise<void> {
    const covered = history.slice(0, summaryAnchor.coveredMessageCount);
    const ids = covered.flatMap(item => "id" in item && typeof item.id === "string" && item.id ? [item.id] : []);
    const result = await patchAnchor({
      id: conversationId,
      ...(segmentId ? { segmentId } : {}),
      summaryAnchor,
      ...(ids.length === covered.length ? { expectedCoveredMessageIds: ids } : {}),
      expectedBoundaryContent: covered.at(-1)?.content ?? ""
    });
    if (!result.summaryAnchor || result.summaryAnchor.coveredMessageCount < summaryAnchor.coveredMessageCount) {
      postCompactHistoryFailure(conversationId);
      return;
    }
    safePostMessage(port, {
      type: "compact-history-result", conversationId, ok: true,
      updated: result.updated, summaryAnchor: result.summaryAnchor
    } satisfies ChatCompactHistoryResultEvent);
  }

  async function handleCompactHistory(msg: OffscreenCompactHistoryMessage): Promise<void> {
    const conversationId = msg.conversationId.trim();
    if (!conversationId || !msg.history.length) {
      postCompactHistoryFailure(conversationId);
      return;
    }

    const runWithLease: <T>(run: () => Promise<T>, options?: { keepalive?: boolean }) => Promise<T> =
      deps.withTask ?? (<T>(run: () => Promise<T>) => run());
    const loadCompaction =
      deps.loadCompaction ?? (async () => (await import("../ai/ladder.js")).runConversationCompaction);

    await runWithLease(async () => {
      try {
        const resolved = await resolveAuthorizedAiProvider({
          ...(msg.providerId !== undefined ? { providerId: msg.providerId } : {}),
          ...(msg.model ? { model: msg.model } : {}),
          sessionId: conversationId
        });
        if (!resolved.ok) {
          postCompactHistoryFailure(conversationId);
          return;
        }
        const runConversationCompaction = await loadCompaction();
        const previous = msg.segmentId ? await loadGeneralAnchor(msg.segmentId, msg.history) : msg.summaryAnchor;
        const anchor = await runConversationCompaction({
          provider: resolved.provider,
          conversationId,
          mode: msg.mode,
          history: msg.history,
          ...(msg.segmentId ? { segmentId: msg.segmentId } : {}),
          ...(previous ? { summaryAnchor: previous } : {})
        });
        if (!anchor) {
          safePostMessage(port, {
            type: "compact-history-result", conversationId, ok: true, updated: false
          } satisfies ChatCompactHistoryResultEvent);
          return;
        }
        await saveSummary(conversationId, msg.history, anchor, msg.segmentId);
      } catch {
        postCompactHistoryFailure(conversationId);
      }
    }, { keepalive: true });
  }

  async function receive(rawMsg: unknown): Promise<void> {
    const msg = parseOffscreenChatPortMessage(rawMsg);
    if (!msg) return;
    switch (msg.action) {
      case "compact-history":
        void handleCompactHistory(msg);
        return;
      case "browser-disable":
        await activeBrowser?.close();
        return;
      case "stop":
        session.abort("user-stop");
        return;
      case "steer-result":
        session.resolveSteers(msg);
        return;
      case "cost-guard-confirm":
        session.resolveCostGuard(msg.ok !== false);
        return;
      case "video-frame-result":
        session.resolveVideoFrame(msg);
        return;
      case "tool-approval-result":
        session.resolveToolApproval(msg);
        return;
      case "player-control-result":
        session.resolvePlayerControl(msg);
        return;
      case "note-tool-result":
        session.resolveNoteTool(msg);
        return;
      case "community-fetch-result":
        session.resolveCommunityFetch(msg);
        return;
      case "chat":
        break;
      default: {
        const _exhaustive: never = msg;
        void _exhaustive;
        return;
      }
    }

    const diagnostic = trackDiagnostic("chat");
    const isNativeVideoRequested = Boolean(msg.nativeVideo?.enabled && msg.nativeVideo.videoUrl);
    const hasLinkedVideo = Boolean(msg.biliVideos?.length);
    let settledContextKey = String(msg.contextKey || "");
    if (!isNativeVideoRequested && msg.context?.isVideoContext !== false) {
      const settled = deps.subtitleSlot.settle(msg);
      if (!settled.ok && !hasLinkedVideo) {
        diagnostic.finish("failed", "media");
        safePostMessage(port, { type: "error", error: settled.error, code: settled.code });
        return;
      }
      settledContextKey = settled.ok && (!hasLinkedVideo || msg.context?.subtitleBody?.length) ? settled.contextKey : "";
    }
    let resolvedTranscriptMode: ChatTranscriptMode | undefined;
    let terminalPosted = false;
    let truncated = false;
    const ackedPort = withCachedContextKey<ChatPortMessage>(
      port,
      settledContextKey,
      () => resolvedTranscriptMode,
      !isNativeVideoRequested,
      (data) => {
        if (data.type === "notice" && data.code === "truncated") truncated = true;
        if (data.type === "done") diagnostic.finish(truncated ? "partial" : "done");
        if (data.type === "error") diagnostic.finish("failed", data.error);
        if (data.type === "done" || data.type === "stopped" || data.type === "error") {
          terminalPosted = true;
        }
      }
    );

    const turn = session.begin();
    const browser = msg.turnKind === "user" && msg.browserScope
      ? createBrowserTools(msg.browserScope, turn.signal, request => turn.requestToolApproval(ackedPort, request), requestId => {
          session.resolveToolApproval({ action: "tool-approval-result", requestId, decision: "deny" });
          safePostMessage(ackedPort, { type: "tool-approval-cancel", requestId });
        }) : undefined;
    activeBrowser = browser;

    try {
      const webSearchRequested = msg.webSearchEnabled === true;
      const [resolved, runLadderChat] = await Promise.all([
        resolveAuthorizedAiProvider({
          ...(msg.providerId !== undefined ? { providerId: msg.providerId } : {}),
          ...(msg.model ? { model: msg.model } : {}),
          ...(msg.conversationId ? { sessionId: msg.conversationId } : {}),
          isStillCurrent: () => turn.isCurrent()
        }),
        deps.loadLadder()
      ]);
      if (!turn.isCurrent()) {
        return;
      }
      if (!resolved.ok) {
        if (!resolved.stale) {
          ackedPort.postMessage({ type: "error", error: resolved.error });
        }
        return;
      }

      const { provider } = resolved;
      diagnostic.setStage("model");
      diagnostic.useProvider(provider);
      const searchResolution = webSearchRequested
        ? await resolveWebSearchRuntime({ signal: turn.signal, provider })
        : undefined;
      if (!turn.isCurrent()) {
        return;
      }
      const effectiveWebSearch = searchResolution?.runtime;
      if (webSearchRequested && !effectiveWebSearch) {
        ackedPort.postMessage({
          type: "notice",
          data: searchResolution?.notice ?? SEARCH_NOT_CONFIGURED_NOTICE
        });
      }

      turn.armIdleTimeout(ackedPort);

      if (shouldDebugLog()) {
        const chatBody = msg.context?.subtitleBody;
        const materialChars = Array.isArray(chatBody)
          ? chatBody.reduce((sum, item) => {
              const text = String(item?.content ?? "").trim();
              return sum + text.length;
            }, 0)
          : 0;
        logInfo("[BILISCRIPT] AI chat material chars:", materialChars);
      }

      const chatContext = msg.context;
      const chatSite = normalizeSiteId(
        chatContext?.site ?? (chatContext?.url ? detectSiteFromUrl(chatContext.url) : undefined)
      );
      const chatCaps = getSiteCapabilities(chatSite);
      const nativeVideoRun = resolveNativeVideoRun({
        purpose: "chat",
        site: chatSite,
        provider,
        ...(msg.nativeVideo !== undefined ? { nativeVideo: msg.nativeVideo } : {}),
        contextUrl: chatContext?.url,
        durationSeconds: chatContext?.videoDuration
      });
      if (nativeVideoRun.status === "rejected") {
        safePostMessage(ackedPort, { type: "error", error: nativeVideoRun.error });
        return;
      }
      const isNativeVideoActive = nativeVideoRun.status === "active";
      let extraToolsMsg: OffscreenChatMessage = msg;
      if (msg.turnKind && msg.turnKind !== "user" && msg.mcpSelection !== undefined) {
        const { mcpSelection: _omitted, ...rest } = msg;
        extraToolsMsg = rest;
      }
      const onNotice = (data: string) => {
        if (turn.isCurrent()) safePostMessage(ackedPort, { type: "notice", data });
      };
      if (hasLinkedVideo) turn.pauseIdleTimeout();
      const [extraToolsFromDeps, crossVideoBundle] = await Promise.all([
        deps.resolveExtraTools
          ? deps.resolveExtraTools({
              msg: extraToolsMsg,
              provider,
              signal: turn.signal,
              webSearchEnabled: webSearchRequested,
              ...(effectiveWebSearch ? { webSearch: effectiveWebSearch } : {}),
              onNotice
            })
          : Promise.resolve(undefined),
        deps.resolveCrossVideoTools && (hasLinkedVideo || chatContext?.isVideoContext !== false)
          ? deps.resolveCrossVideoTools({ msg, provider, signal: turn.signal, onNotice })
          : Promise.resolve(undefined)
      ]);
      if (!turn.isCurrent()) {
        return;
      }
      if (hasLinkedVideo) turn.armIdleTimeout(ackedPort);
      const extraTools: ToolDescriptor<ToolStatusPayload>[] = [
        ...(browser?.tools ?? []),
        ...(crossVideoBundle?.descriptors ?? []),
        ...(extraToolsFromDeps ?? [])
      ];
      let effectiveChatContext = chatContext;
      let segmentAnchor: ConversationSummaryAnchor | undefined;
      const general = chatContext?.isVideoContext === false && !msg.videoContextRemoved;
      const segmentId = general && msg.conversationId === GENERAL_MAIN_STREAM_ID ? msg.activeSegmentId : undefined;
      if (chatContext && msg.turnKind === "user" && msg.conversationId) {
        const loadPersonalMemories = async () => {
          const resp = await sendRuntimeMessagePromise({ type: "get-settings" }).catch(() => null);
          const raw = resp?.ok && "settings" in resp ? resp.settings?.personalMemories : undefined;
          return normalizePersonalMemories(raw);
        };
        const history = msg.history ?? [];
        const [storedAnchor, personalMemories] = general ? await Promise.all([
          segmentId ? loadGeneralAnchor(segmentId, history) : undefined,
          chatContext.personalMemories !== undefined
            ? normalizePersonalMemories(chatContext.personalMemories)
            : loadPersonalMemories()
        ]) : [];
        if (!turn.isCurrent()) {
          return;
        }
        segmentAnchor = storedAnchor;
        const activeSegmentId = general ? segmentId ?? msg.conversationId : videoSegmentId(msg.conversationId);
        const anchor = general || !isSummaryAnchorValidForMessages(history, msg.summaryAnchor)
          ? segmentAnchor : msg.summaryAnchor;
        const precheck = await precheckIndexedGeneralHistory(generalHistory, {
          activeSegmentId,
          ...(anchor ? { coveredMessageCount: anchor.coveredMessageCount } : {}),
          userText: msg.generalUserText ?? ""
        });
        if (!turn.isCurrent()) return;
        effectiveChatContext = {
          ...chatContext,
          ...(personalMemories ? { personalMemories } : {}),
          ...(precheck.promptBlock ? { generalRecallNote: precheck.promptBlock } : {})
        };
        for (const tool of createGeneralHistoryTools<ToolStatusPayload>({ source: generalHistory })) {
          if (!extraTools.some((existing) => existing.name === tool.name)) {
            extraTools.push(tool);
          }
        }
        if (general && !extraTools.some((existing) => existing.name === "remember_memory")) {
          extraTools.push(
            createPersonalMemoryTool<ToolStatusPayload>({
              getMemories: loadPersonalMemories,
              saveMemories: async (next) => {
                const res = await sendRuntimeMessagePromise({
                  type: "save-settings",
                  settings: { personalMemories: next }
                });
                if (!res?.ok) throw new Error("保存个人记忆失败，请重试");
              },
              createId: () => `mem_${crypto.randomUUID().slice(0, 8)}`
            })
          );
        }
      }
      if (
        msg.playerControlToolEnabled === true &&
        !extraTools.some((tool) => tool.name === "control_video_player")
      ) {
        extraTools.push(
          createControlVideoPlayerToolDescriptor<ToolStatusPayload>({
            site: chatSite,
            ...(typeof chatContext?.videoDuration === "number" &&
            Number.isFinite(chatContext.videoDuration) &&
            chatContext.videoDuration > 0
              ? { duration: chatContext.videoDuration }
              : {}),
            execute: (command) => turn.requestPlayerControl(ackedPort, command)
          })
        );
      }
      const hasVideoContextForNotes = Boolean(
        chatContext &&
          chatContext.isVideoContext !== false &&
          (String(chatContext.bvid || "").trim() || String(chatContext.url || "").trim())
      );
      if (
        hasVideoContextForNotes &&
        !extraTools.some((tool) => tool.name === MANAGE_VIDEO_NOTES_TOOL_NAME)
      ) {
        extraTools.push(
          createManageVideoNotesToolDescriptor({
            execute: (request) => turn.requestNoteTool(ackedPort, request),
            ...(msg.noteExportTarget !== undefined ? { defaultExportTarget: msg.noteExportTarget } : {}),
            ...(msg.noteDownloadSubdir !== undefined ? { downloadSubdir: msg.noteDownloadSubdir } : {})
          })
        );
      }
      const sessionApprovedKeys = new Set<string>(
        Array.isArray(msg.sessionApprovedTools)
          ? msg.sessionApprovedTools.map((item) => String(item || "").trim()).filter(Boolean)
          : []
      );

      const biliAid = String(chatContext?.aid || "").trim();
      const biliCid = String(chatContext?.cid || "").trim();
      const fetchBiliHotCommentsOnDemand = () =>
        fetchHotCommentsResultJson(bgFetchJson, biliAid, 20, {
          includeHighLikedReplies: true,
          ...(chatContext?.authorMid ? { authorMid: chatContext.authorMid } : {})
        });
      const fetchBiliDanmakuOnDemand = async (): Promise<DanmakuResult> => {
        const res = await turn.requestCommunityFetch(ackedPort, {
          kind: "danmaku",
          cid: biliCid,
          ...(typeof chatContext?.videoDuration === "number" && Number.isFinite(chatContext.videoDuration) && chatContext.videoDuration > 0
            ? { durationSeconds: chatContext.videoDuration }
            : {}),
          ...(chatContext?.authorMid ? { authorMid: String(chatContext.authorMid) } : {})
        });
        return res.kind === "danmaku"
          ? { digest: res.digest, status: res.status, ...(res.error ? { error: res.error } : {}) }
          : { digest: null, status: "fetch_failed", error: "弹幕回执格式异常" };
      };
      const hasPreloadedYoutubeComments = Boolean(
        chatContext &&
          ((Array.isArray(chatContext.hotComments) && chatContext.hotComments.length > 0) ||
            chatContext.hotCommentsStatus === "present" ||
            chatContext.hotCommentsDisabled === true ||
            chatContext.hotCommentsStatus === "fetch_failed")
      );
      const hasPreloadedBiliDanmaku =
        chatContext?.danmakuStatus === "present" && hasDanmakuContent(chatContext.danmakuDigest);

      const effectiveMsg: OffscreenChatMessage =
        effectiveChatContext && effectiveChatContext !== chatContext
          ? { ...msg, context: effectiveChatContext, ...(segmentId ? { summaryAnchor: segmentAnchor ?? null } : {}) }
          : msg;
      await runLadderChat(
        {
          msg: crossVideoBundle?.linkedVideoSections
            ? { ...effectiveMsg, prompt: formatBiliChatPrompt(effectiveMsg.prompt ?? "", crossVideoBundle.linkedVideoSections) }
            : effectiveMsg,
          provider,
          port: ackedPort,
          signal: turn.signal,
          ...(msg.supportsSteering ? { takeSteers: () => turn.takeSteers(ackedPort) } : {}),
          ...(effectiveWebSearch ? { webSearch: effectiveWebSearch } : {}),
          ...(!isNativeVideoActive && msg.videoFrameToolEnabled === true && chatCaps.supportsCurrentFrameCapture
            ? { captureCurrentVideoFrame: (request?: VideoFrameCaptureRequest) => turn.requestVideoFrame(ackedPort, request) }
            : {}),
          ...(chatCaps.supportsHotComments && chatSite === "bilibili" && biliAid
            ? {
                fetchHotComments: fetchBiliHotCommentsOnDemand,
                fetchCommentImage: fetchBiliCommentImage
              }
            : chatCaps.supportsHotComments && chatSite === "youtube" && chatContext?.isVideoContext !== false
              ? {
                  fetchHotComments: hasPreloadedYoutubeComments
                    ? async (): Promise<ToolLoopHotCommentsOutcome> => ({
                        comments: chatContext?.hotComments ?? [],
                        status: normalizeHotCommentsStatus(
                          chatContext?.hotCommentsStatus,
                          chatContext?.hotComments ?? [],
                          chatContext?.hotCommentsError
                        ),
                        ...(chatContext?.hotCommentsError ? { error: chatContext.hotCommentsError } : {})
                      })
                    : async (): Promise<ToolLoopHotCommentsOutcome> => {
                        const res = await turn.requestCommunityFetch(ackedPort, {
                          kind: "hot-comments",
                          ...(String(chatContext?.bvid || "").trim()
                            ? { videoId: String(chatContext?.bvid || "").trim() }
                            : {}),
                          limit: 20
                        });
                        return res.kind === "hot-comments"
                          ? {
                              comments: res.comments,
                              status: res.status,
                              ...(res.error ? { error: res.error } : {})
                            }
                          : { comments: [], status: "fetch_failed", error: "评论回执格式异常" };
                      }
                }
              : {}),
          ...(chatCaps.supportsDanmaku && chatSite === "bilibili" && biliCid
            ? {
                fetchDanmakuSummary: hasPreloadedBiliDanmaku
                  ? async () => ({ digest: chatContext?.danmakuDigest ?? null, status: "present" as const })
                  : fetchBiliDanmakuOnDemand
              }
            : {}),
          ...(crossVideoBundle?.readTranscriptRange ? { readTranscriptRange: crossVideoBundle.readTranscriptRange } : {}),
          ...(extraTools.length ? { extraTools } : {}),
          ...(browser ? { maxToolHops: browser.maxToolHops } : {}),
          requestApproval: (request) => turn.requestToolApproval(ackedPort, request),
          sessionApprovedKeys
        },
        {
          askCostGuard: (costPort, message) => turn.askCostGuard(costPort, message),
          onProvider: diagnostic.useProvider,
          onRetry: diagnostic.onRetry,
          onSummaryAnchor: async anchor => {
            if (!turn.isCurrent() || !msg.conversationId || !msg.history) return;
            await saveSummary(msg.conversationId, msg.history, anchor, segmentId);
          },
          onTranscriptMode: (mode) => {
            resolvedTranscriptMode = mode;
          },
          onActivity: () => {
            turn.armIdleTimeout(ackedPort);
          },
          pauseIdleTimeout: () => {
            turn.pauseIdleTimeout();
          }
        }
      );
    } catch (e) {
      if (!turn.isCurrent()) {
        return;
      }
      ackedPort.postMessage({
        type: "error",
        error: e instanceof Error && e.message ? e.message : String(e)
      });
    } finally {
      if (turn.getAbortReason() === "user-stop" && !terminalPosted) {
        ackedPort.postMessage({ type: "stopped", reason: "已停止生成" });
      }
      const cancelRequestedAt = turn.getCancelRequestedAt();
      if (cancelRequestedAt !== null) {
        const upstreamEndedAt = Date.now();
        logInfo("[BILISCRIPT] cancel stop-loss", {
          channel: "offscreen-chat",
          generation: turn.generation,
          reason: turn.getAbortReason() ?? "user-stop",
          cancelRequestedAt,
          upstreamEndedAt,
          stopLatencyMs: Math.max(0, upstreamEndedAt - cancelRequestedAt)
        });
      }
      if (browser) {
        if (activeBrowser === browser) activeBrowser = undefined;
        await browser.close();
      }
      turn.finish();
    }
  }

  return { receive, disconnect: () => session.abort("disconnect") };
}
