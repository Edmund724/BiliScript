import { bgFetchJson } from "../bilibili/gateway-core.js";
import { fetchHotCommentsResultJson } from "../bilibili/hot-comments.js";
import { makeAbortedError } from "../shared/error-helpers.js";
import { logInfo, shouldDebugLog } from "../shared/logging.js";
import { consumeRuntimeLastError, safePostMessage, sendRuntimeMessagePromise } from "../shared/messaging.js";
import { detectSiteFromUrl, getSiteCapabilities, normalizeSiteId } from "../shared/site.js";
import { normalizeHotCommentsStatus } from "../shared/video-dto.js";
import { isTextAttachmentPart } from "../shared/text-attachments.js";
import {
  checkHostPermissionFromOffscreen,
  HOST_INVALID_ORIGIN_HINT,
  HOST_PERMISSION_HINT
} from "../core/host-permissions.js";
import { resolveNativeVideoRun } from "../ai/youtube-native-video.js";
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
} from "../ai/types.js";
import {
  isVideoFrameDetail,
  isVideoFrameQualityWarning,
  isVideoFrameResolution,
  normalizeVideoFrameResolution
} from "../shared/video-frame-detail.js";
import type {
  ReadTranscriptRangeFn,
  ToolApprovalDecision,
  ToolApprovalRequest,
  ToolDescriptor,
  ToolStatusPayload
} from "../ai/tool-loop.js";
import { createControlVideoPlayerToolDescriptor } from "../ai/player-control-tool.js";
import {
  isVideoPlayerControlResult,
  type VideoPlayerControlCommand,
  type VideoPlayerControlResult
} from "../shared/video-player-control.js";
import {
  createManageVideoNotesToolDescriptor,
  MANAGE_VIDEO_NOTES_TOOL_NAME,
  type ManageVideoNotesExecutionRequest,
  type ManageVideoNotesExecutionResult
} from "../ai/manage-video-notes-tool.js";
import type { ChatCompactHistoryResultEvent, ChatPortMessage, ChatTranscriptMode } from "../chat/protocol.js";
import { isChatMcpSelectionPayload } from "../chat/mcp-prefs.js";
import type {
  OffscreenChatMessage,
  OffscreenChatPortMessage,
  OffscreenCompactHistoryMessage,
  OffscreenPlayerControlResultMessage,
  OffscreenNoteToolResultMessage,
  OffscreenToolApprovalResultMessage,
  OffscreenVideoFrameResultMessage
} from "../shared/messaging-protocol.js";
import type {
  PatchConversationSummaryAnchorInput,
  PatchConversationSummaryAnchorResult
} from "../subtitle/idb-store.js";
import type { createSubtitleBodySlot } from "./offscreen-subtitle-slot.js";

const DEFAULT_STREAM_IDLE_TIMEOUT_MS = 90_000;

interface PostMessagePort {
  postMessage(message: unknown): void;
}

export interface AttachOffscreenChatPortDeps {
  subtitleSlot: ReturnType<typeof createSubtitleBodySlot>;
  loadLadder: () => Promise<typeof import("../ai/ladder.js").runLadderChat>;
  withTask?: <T>(run: () => Promise<T>) => Promise<T>;
  loadCompaction?: () => Promise<typeof import("../ai/ladder.js").runConversationCompaction>;
  patchSummaryAnchor?: (
    input: PatchConversationSummaryAnchorInput
  ) => Promise<PatchConversationSummaryAnchorResult>;
  resolveExtraTools?: (input: {
    msg: OffscreenChatMessage;
    provider: AiProvider;
    signal: AbortSignal;
    webSearch?: WebSearchRuntime;
    onNotice?: (text: string) => void;
  }) => Promise<readonly ToolDescriptor<ToolStatusPayload>[]> | readonly ToolDescriptor<ToolStatusPayload>[];
  resolveCrossVideoTools?: (input: {
    msg: OffscreenChatMessage;
    provider: AiProvider;
    signal: AbortSignal;
  }) =>
    | Promise<{
        descriptors: readonly ToolDescriptor<ToolStatusPayload>[];
        readTranscriptRange?: ReadTranscriptRangeFn;
      }>
    | {
        descriptors: readonly ToolDescriptor<ToolStatusPayload>[];
        readTranscriptRange?: ReadTranscriptRangeFn;
      };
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
    (raw.context === undefined || isRecord(raw.context)) &&
    (raw.history === undefined || Array.isArray(raw.history)) &&
    (raw.prompt === undefined || typeof raw.prompt === "string") &&
    (raw.providerId === undefined || typeof raw.providerId === "string") &&
    (raw.model === undefined || typeof raw.model === "string") &&
    (raw.conversationId === undefined || typeof raw.conversationId === "string") &&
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
    case "stop":
      return { action: "stop" };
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
    case "compact-history": {
      const batchMessages = Array.isArray(raw.batchMessages)
        ? raw.batchMessages.filter(
            (item): item is { role: "user" | "assistant"; content: string } =>
              isRecord(item) &&
              (item.role === "user" || item.role === "assistant") &&
              typeof item.content === "string"
          )
        : [];
      const expectedCoveredMessageIds = Array.isArray(raw.expectedCoveredMessageIds)
        ? raw.expectedCoveredMessageIds.filter((item): item is string => typeof item === "string")
        : undefined;
      return {
        action: "compact-history",
        conversationId: typeof raw.conversationId === "string" ? raw.conversationId : "",
        ...(typeof raw.providerId === "string" ? { providerId: raw.providerId } : {}),
        ...(typeof raw.model === "string" ? { model: raw.model } : {}),
        ...(typeof raw.previousSummaryText === "string" ? { previousSummaryText: raw.previousSummaryText } : {}),
        batchMessages,
        coveredMessageCount: typeof raw.coveredMessageCount === "number" ? raw.coveredMessageCount : Number(raw.coveredMessageCount),
        ...(expectedCoveredMessageIds ? { expectedCoveredMessageIds } : {}),
        ...(typeof raw.expectedBoundaryContent === "string" ? { expectedBoundaryContent: raw.expectedBoundaryContent } : {})
      };
    }
    case "chat":
      return isOffscreenChatMessage(raw) ? raw : null;
    default:
      return null;
  }
}

async function defaultPatchSummaryAnchorViaBackground(
  input: PatchConversationSummaryAnchorInput
): Promise<PatchConversationSummaryAnchorResult> {
  const resp = await sendRuntimeMessagePromise({
    type: "subtitle-cache",
    op: "patch-conversation-summary-anchor",
    id: input.id,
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
  includeCachedContextKey = true
) {
  return {
    postMessage: (data: T): void => {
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

async function resolveAuthorizedAiProvider(input: {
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
      error: permission.status === "invalid-origin" ? HOST_INVALID_ORIGIN_HINT : HOST_PERMISSION_HINT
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

interface PendingVideoFrame {
  requestId: string;
  generation: number;
  port: PostMessagePort;
  resolve: (frame: CapturedVideoFrame | CapturedVideoFrame[]) => void;
  reject: (error: Error) => void;
}

interface PendingToolApproval {
  requestId: string;
  generation: number;
  port: PostMessagePort;
  resolve: (decision: ToolApprovalDecision) => void;
  reject: (error: Error) => void;
}

interface PendingPlayerControl {
  requestId: string;
  generation: number;
  port: PostMessagePort;
  resolve: (result: VideoPlayerControlResult) => void;
  reject: (error: Error) => void;
}

interface PendingNoteTool {
  requestId: string;
  generation: number;
  port: PostMessagePort;
  resolve: (result: ManageVideoNotesExecutionResult) => void;
  reject: (error: Error) => void;
}

interface TurnHandle {
  readonly generation: number;
  readonly signal: AbortSignal;
  isCurrent(): boolean;
  armIdleTimeout(targetPort: PostMessagePort): void;
  pauseIdleTimeout(): void;
  askCostGuard(targetPort: PostMessagePort, message: string): Promise<boolean>;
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
      ...(request.detail !== undefined ? { detail: request.detail } : {})
    };
  }
  if (request !== undefined && request.detail !== undefined) {
    return { detail: request.detail };
  }
  return {};
}

class TurnSession {
  private readonly streamIdleTimeoutMs: number;
  private generationSeq = 0;
  private activeGeneration = 0;
  private activeController: AbortController | null = null;
  private pendingCostGuard: PendingCostGuard | null = null;
  private pendingVideoFrame: PendingVideoFrame | null = null;
  private pendingToolApproval: PendingToolApproval | null = null;
  private pendingPlayerControls = new Map<string, PendingPlayerControl>();
  private playerControlSeq = 0;
  private pendingNoteTools = new Map<string, PendingNoteTool>();
  private noteToolSeq = 0;
  private idleTimeoutId: ReturnType<typeof setTimeout> | null = null;
  private idleTimeoutGeneration = 0;

  constructor(streamIdleTimeoutMs: number) {
    this.streamIdleTimeoutMs = streamIdleTimeoutMs;
  }

  begin(): TurnHandle {
    this.abort();
    const generation = ++this.generationSeq;
    const controller = new AbortController();
    this.activeGeneration = generation;
    this.activeController = controller;
    return {
      generation,
      signal: controller.signal,
      isCurrent: () => this.isCurrent(generation),
      armIdleTimeout: (targetPort) => this.armIdleTimeout(generation, targetPort),
      pauseIdleTimeout: () => this.pauseIdleTimeout(generation),
      askCostGuard: (targetPort, message) => this.askCostGuard(generation, targetPort, message),
      requestVideoFrame: (targetPort, request) => this.requestVideoFrame(generation, targetPort, request),
      requestToolApproval: (targetPort, request) => this.requestToolApproval(generation, targetPort, request),
      requestPlayerControl: (targetPort, command) => this.requestPlayerControl(generation, targetPort, command),
      requestNoteTool: (targetPort, request) => this.requestNoteTool(generation, targetPort, request),
      finish: () => this.finish(generation)
    };
  }

  isCurrent(generation: number): boolean {
    return (
      generation === this.activeGeneration &&
      this.activeController !== null &&
      !this.activeController.signal.aborted
    );
  }

  abort(): void {
    if (this.pendingCostGuard) {
      const resolve = this.pendingCostGuard.resolve;
      this.pendingCostGuard = null;
      resolve(false);
    }
    if (this.pendingVideoFrame) {
      const pending = this.pendingVideoFrame;
      this.pendingVideoFrame = null;
      safePostMessage(pending.port, { type: "video-frame-cancel", requestId: pending.requestId });
      pending.reject(new Error("截图请求已中止"));
    }
    if (this.pendingToolApproval) {
      const pending = this.pendingToolApproval;
      this.pendingToolApproval = null;
      safePostMessage(pending.port, { type: "tool-approval-cancel", requestId: pending.requestId });
      pending.reject(makeAbortedError());
    }
    if (this.pendingPlayerControls.size > 0) {
      const pendingList = [...this.pendingPlayerControls.values()];
      this.pendingPlayerControls.clear();
      for (const pending of pendingList) {
        safePostMessage(pending.port, { type: "player-control-cancel", requestId: pending.requestId });
        pending.reject(makeAbortedError());
      }
    }
    if (this.pendingNoteTools.size > 0) {
      const pendingList = [...this.pendingNoteTools.values()];
      this.pendingNoteTools.clear();
      for (const pending of pendingList) {
        safePostMessage(pending.port, { type: "note-tool-cancel", requestId: pending.requestId });
        pending.reject(makeAbortedError());
      }
    }
    if (this.activeController && !this.activeController.signal.aborted) {
      this.activeController.abort();
    }
    this.activeController = null;
    this.activeGeneration = 0;
    this.pauseIdleTimeout();
  }

  armIdleTimeout(generation: number, targetPort: PostMessagePort): void {
    if (!this.isCurrent(generation)) {
      return;
    }
    this.pauseIdleTimeout(generation);
    this.idleTimeoutGeneration = generation;
    this.idleTimeoutId = setTimeout(() => {
      if (this.isCurrent(generation)) {
        this.abort();
        targetPort.postMessage({
          type: "error",
          error: "请求超时（90 秒未返回任何数据），已自动中断"
        });
      }
    }, this.streamIdleTimeoutMs);
  }

  pauseIdleTimeout(generation?: number): void {
    if (generation !== undefined && generation !== this.idleTimeoutGeneration) {
      return;
    }
    if (this.idleTimeoutId) {
      clearTimeout(this.idleTimeoutId);
      this.idleTimeoutId = null;
    }
    this.idleTimeoutGeneration = 0;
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
    resolve(generation === this.activeGeneration ? ok : false);
  }

  requestVideoFrame(
    generation: number,
    targetPort: PostMessagePort,
    request?: VideoFrameCaptureRequest
  ): Promise<CapturedVideoFrame | CapturedVideoFrame[]> {
    return new Promise((resolve, reject) => {
      if (!this.isCurrent(generation) || this.pendingVideoFrame) {
        reject(new Error("当前无法发起截图请求"));
        return;
      }
      const requestId = `video-frame-${generation}-${Date.now()}`;
      this.pendingVideoFrame = { requestId, generation, port: targetPort, resolve, reject };
      try {
        targetPort.postMessage({
          type: "video-frame-request",
          requestId,
          ...buildVideoFrameRequestFields(request)
        });
      } catch (error) {
        this.pendingVideoFrame = null;
        reject(error instanceof Error ? error : new Error(String(error)));
      }
    });
  }

  resolveVideoFrame(msg: OffscreenVideoFrameResultMessage): void {
    if (this.pendingVideoFrame?.requestId !== msg.requestId) {
      return;
    }
    const pending = this.pendingVideoFrame;
    this.pendingVideoFrame = null;
    if (pending.generation !== this.activeGeneration) {
      pending.reject(new Error("截图请求已过期"));
    } else if (msg.error) {
      pending.reject(new Error(msg.error));
    } else if (
      Array.isArray(msg.frames) &&
      msg.frames.every((frame) => frame.image?.mime && frame.image.data && Number.isFinite(frame.currentTime))
    ) {
      pending.resolve(msg.frames);
    } else if (
      msg.image?.mime &&
      msg.image.data &&
      typeof msg.currentTime === "number" &&
      Number.isFinite(msg.currentTime)
    ) {
      pending.resolve({
        image: msg.image,
        currentTime: msg.currentTime,
        ...(msg.detail !== undefined ? { detail: msg.detail } : {}),
        ...(msg.sourceResolution !== undefined ? { sourceResolution: msg.sourceResolution } : {}),
        ...(msg.outputResolution !== undefined ? { outputResolution: msg.outputResolution } : {}),
        ...(msg.qualityWarning !== undefined ? { qualityWarning: msg.qualityWarning } : {})
      });
    } else {
      pending.reject(new Error("截图回执缺少图片或播放时间"));
    }
  }

  requestToolApproval(
    generation: number,
    targetPort: PostMessagePort,
    request: ToolApprovalRequest
  ): Promise<ToolApprovalDecision> {
    return new Promise((resolve, reject) => {
      if (!this.isCurrent(generation) || this.pendingToolApproval) {
        reject(new Error("当前无法发起工具审批请求"));
        return;
      }
      this.pauseIdleTimeout(generation);
      this.pendingToolApproval = {
        requestId: request.requestId,
        generation,
        port: targetPort,
        resolve,
        reject
      };
      try {
        targetPort.postMessage({
          type: "tool-approval-request",
          ...request
        });
      } catch (error) {
        this.pendingToolApproval = null;
        reject(error instanceof Error ? error : new Error(String(error)));
      }
    });
  }

  resolveToolApproval(msg: OffscreenToolApprovalResultMessage): void {
    if (this.pendingToolApproval?.requestId !== msg.requestId) {
      return;
    }
    const pending = this.pendingToolApproval;
    this.pendingToolApproval = null;
    if (!this.isCurrent(pending.generation)) {
      pending.reject(makeAbortedError());
      return;
    }
    this.armIdleTimeout(pending.generation, pending.port);
    pending.resolve(msg.decision);
  }

  requestPlayerControl(
    generation: number,
    targetPort: PostMessagePort,
    command: VideoPlayerControlCommand
  ): Promise<VideoPlayerControlResult> {
    return new Promise((resolve, reject) => {
      if (!this.isCurrent(generation)) {
        reject(makeAbortedError());
        return;
      }
      const requestId = `player-control-${generation}-${++this.playerControlSeq}-${Date.now()}`;
      this.pendingPlayerControls.set(requestId, {
        requestId,
        generation,
        port: targetPort,
        resolve,
        reject
      });
      try {
        targetPort.postMessage({
          type: "player-control-request",
          requestId,
          command
        });
      } catch (error) {
        this.pendingPlayerControls.delete(requestId);
        reject(error instanceof Error ? error : new Error(String(error)));
      }
    });
  }

  resolvePlayerControl(msg: OffscreenPlayerControlResultMessage): void {
    const pending = this.pendingPlayerControls.get(msg.requestId);
    if (!pending) {
      return;
    }
    this.pendingPlayerControls.delete(msg.requestId);
    if (!this.isCurrent(pending.generation)) {
      pending.reject(makeAbortedError());
      return;
    }
    this.armIdleTimeout(pending.generation, pending.port);
    pending.resolve(msg.result);
  }

  requestNoteTool(
    generation: number,
    targetPort: PostMessagePort,
    request: ManageVideoNotesExecutionRequest
  ): Promise<ManageVideoNotesExecutionResult> {
    return new Promise((resolve, reject) => {
      if (!this.isCurrent(generation)) {
        reject(makeAbortedError());
        return;
      }
      this.pauseIdleTimeout(generation);
      const requestId = `note-tool-${generation}-${++this.noteToolSeq}`;
      this.pendingNoteTools.set(requestId, {
        requestId,
        generation,
        port: targetPort,
        resolve,
        reject
      });
      try {
        targetPort.postMessage({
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
      } catch (error) {
        this.pendingNoteTools.delete(requestId);
        if (this.pendingNoteTools.size === 0) {
          this.armIdleTimeout(generation, targetPort);
        }
        reject(error instanceof Error ? error : new Error(String(error)));
      }
    });
  }

  resolveNoteTool(msg: OffscreenNoteToolResultMessage): void {
    const pending = this.pendingNoteTools.get(msg.requestId);
    if (!pending) {
      return;
    }
    this.pendingNoteTools.delete(msg.requestId);
    if (!this.isCurrent(pending.generation)) {
      pending.reject(makeAbortedError());
      return;
    }
    if (this.pendingNoteTools.size === 0) {
      this.armIdleTimeout(pending.generation, pending.port);
    }
    pending.resolve({
      ok: msg.ok,
      content: typeof msg.content === "string" ? msg.content : msg.error || (msg.ok ? "已完成" : "执行失败"),
      ...(msg.meta !== undefined ? { meta: msg.meta } : {}),
      ...(msg.resultCount !== undefined ? { resultCount: msg.resultCount } : {}),
      ...(msg.error !== undefined ? { error: msg.error } : {})
    });
  }

  private finish(generation: number): void {
    this.pauseIdleTimeout(generation);
    if (generation === this.activeGeneration) {
      this.activeController = null;
      this.activeGeneration = 0;
    }
  }
}

export function attachOffscreenChatPort(
  port: chrome.runtime.Port,
  deps: AttachOffscreenChatPortDeps
): void {
  const session = new TurnSession(deps.streamIdleTimeoutMs ?? DEFAULT_STREAM_IDLE_TIMEOUT_MS);

  const postCompactHistoryFailure = (conversationId: string): void => {
    safePostMessage(port, {
      type: "compact-history-result",
      conversationId,
      ok: false
    } satisfies ChatCompactHistoryResultEvent);
  };

  async function handleCompactHistory(msg: OffscreenCompactHistoryMessage): Promise<void> {
    const conversationId = String(msg.conversationId || "").trim();
    const coveredMessageCount = Number(msg.coveredMessageCount);
    const batchMessages = Array.isArray(msg.batchMessages)
      ? msg.batchMessages.filter(
          (item): item is { role: "user" | "assistant"; content: string } =>
            Boolean(item) &&
            (item.role === "user" || item.role === "assistant") &&
            typeof item.content === "string" &&
            item.content.trim().length > 0
        )
      : [];
    if (!conversationId || !Number.isInteger(coveredMessageCount) || coveredMessageCount <= 0 || batchMessages.length === 0) {
      postCompactHistoryFailure(conversationId);
      return;
    }

    const runWithLease = deps.withTask ?? (<T>(run: () => Promise<T>) => run());
    const patchAnchor = deps.patchSummaryAnchor ?? defaultPatchSummaryAnchorViaBackground;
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
        const anchor = await runConversationCompaction({
          provider: resolved.provider,
          plan: {
            previousSummaryText: typeof msg.previousSummaryText === "string" ? msg.previousSummaryText : "",
            batchMessages,
            coveredMessageCount,
            ...(Array.isArray(msg.expectedCoveredMessageIds)
              ? { expectedCoveredMessageIds: msg.expectedCoveredMessageIds }
              : {}),
            expectedBoundaryContent:
              typeof msg.expectedBoundaryContent === "string" ? msg.expectedBoundaryContent : ""
          }
        });
        if (!anchor) {
          postCompactHistoryFailure(conversationId);
          return;
        }
        const patchResult = await patchAnchor({
          id: conversationId,
          summaryAnchor: anchor,
          ...(Array.isArray(msg.expectedCoveredMessageIds)
            ? { expectedCoveredMessageIds: msg.expectedCoveredMessageIds }
            : {}),
          ...(typeof msg.expectedBoundaryContent === "string"
            ? { expectedBoundaryContent: msg.expectedBoundaryContent }
            : {})
        });
        const resolvedAnchor: ConversationSummaryAnchor | undefined = patchResult.summaryAnchor;
        safePostMessage(port, {
          type: "compact-history-result",
          conversationId,
          ok: true,
          updated: patchResult.updated,
          ...(resolvedAnchor ? { summaryAnchor: resolvedAnchor } : {})
        } satisfies ChatCompactHistoryResultEvent);
      } catch {
        postCompactHistoryFailure(conversationId);
      }
    });
  }

  port.onMessage.addListener(async (rawMsg) => {
    const msg = parseOffscreenChatPortMessage(rawMsg);
    if (!msg) return;
    switch (msg.action) {
      case "compact-history":
        void handleCompactHistory(msg);
        return;
      case "stop":
        session.abort();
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
      case "chat":
        break;
      default: {
        const _exhaustive: never = msg;
        void _exhaustive;
        return;
      }
    }

    const isNativeVideoRequested = Boolean(msg.nativeVideo?.enabled && msg.nativeVideo.videoUrl);
    let settledContextKey = String(msg.contextKey || "");
    if (!isNativeVideoRequested) {
      const settled = deps.subtitleSlot.settle(msg);
      if (!settled.ok) {
        safePostMessage(port, { type: "error", error: settled.error, code: settled.code });
        return;
      }
      settledContextKey = settled.contextKey;
    }
    let resolvedTranscriptMode: ChatTranscriptMode | undefined;
    const ackedPort = withCachedContextKey<ChatPortMessage>(
      port,
      settledContextKey,
      () => resolvedTranscriptMode,
      !isNativeVideoRequested
    );

    const turn = session.begin();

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
      const [extraToolsFromDeps, crossVideoBundle] = await Promise.all([
        deps.resolveExtraTools
          ? deps.resolveExtraTools({
              msg,
              provider,
              signal: turn.signal,
              ...(effectiveWebSearch ? { webSearch: effectiveWebSearch } : {}),
              onNotice: (text) => safePostMessage(ackedPort, { type: "notice", data: text })
            })
          : Promise.resolve(undefined),
        deps.resolveCrossVideoTools
          ? deps.resolveCrossVideoTools({ msg, provider, signal: turn.signal })
          : Promise.resolve(undefined)
      ]);
      if (!turn.isCurrent()) {
        return;
      }
      const extraTools: ToolDescriptor<ToolStatusPayload>[] = [
        ...(crossVideoBundle?.descriptors ?? []),
        ...(extraToolsFromDeps ?? [])
      ];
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

      await runLadderChat(
        {
          msg,
          provider,
          port: ackedPort,
          signal: turn.signal,
          ...(effectiveWebSearch ? { webSearch: effectiveWebSearch } : {}),
          ...(!isNativeVideoActive && msg.videoFrameToolEnabled === true && chatCaps.supportsCurrentFrameCapture
            ? { captureCurrentVideoFrame: (request?: VideoFrameCaptureRequest) => turn.requestVideoFrame(ackedPort, request) }
            : {}),
          ...(chatCaps.supportsHotComments && chatSite === "bilibili" && String(chatContext?.aid || "").trim()
            ? { fetchHotComments: () => fetchHotCommentsResultJson(bgFetchJson, String(chatContext?.aid), 20) }
            : chatCaps.supportsHotComments && chatSite === "youtube" && Array.isArray(chatContext?.hotComments)
              ? {
                  fetchHotComments: async () => ({
                    comments: chatContext.hotComments ?? [],
                    status: normalizeHotCommentsStatus(chatContext.hotCommentsStatus, chatContext.hotComments ?? [])
                  })
                }
              : {}),
          ...(crossVideoBundle?.readTranscriptRange ? { readTranscriptRange: crossVideoBundle.readTranscriptRange } : {}),
          ...(extraTools.length ? { extraTools } : {}),
          requestApproval: (request) => turn.requestToolApproval(ackedPort, request),
          sessionApprovedKeys
        },
        {
          askCostGuard: (costPort, message) => turn.askCostGuard(costPort, message),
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
      turn.finish();
    }
  });

  port.onDisconnect.addListener(() => {
    consumeRuntimeLastError();
    session.abort();
  });
}
