import { streamChat as _streamChat } from "./client.js";
import { chatCompletion as _chatCompletion } from "./completion.js";
import { buildBudgetPlan as _buildBudgetPlan, MATERIAL_BUDGET_CHARS, SEGMENT_INPUT_CHARS } from "./budgeter.js";
import { orchestrateMapReduce as _orchestrateMapReduce } from "./map-reduce.js";
import { resolveFollowupContext as _resolveFollowupContext } from "./followup-context.js";
import { sliceActiveHistory, type SummaryAnchorLike } from "./compaction.js";
import type { ConversationBudgetState } from "./conversation-budget.js";
export type { ConversationBudgetState };
export { runConversationCompaction } from "./compact-history.js";
import { runCostGuard } from "./cost-guard.js";
import { estimateTokensFromChars } from "./usage-stats.js";
import { normalizeImageParts } from "./conversation.js";
import { isGeneralMainStreamId } from "./conversation-types.js";
import { normalizeTextAttachmentParts } from "../shared/text-attachments.js";
import { clearL0Bm25Cache, resolveCachedL0SubtitleLines, type SubtitleIndexStore } from "./l0-bm25.js";
export { clearL0Bm25Cache };
import {
  detectInteractionAnchorPlan,
  doesPromptNeedVisualFrame,
  isLongVideoForHybridChat,
  isMacroSummaryTurn,
  LOCAL_HYBRID_MIN_CHARS,
  resolveLongVideoHybridContext,
  type InteractionAnchorHint
} from "./chat-hybrid-retrieval.js";
import type { chatCompletion as ChatCompletionFn } from "./completion.js";
import type { ChatEventSink, ChatTranscriptMode, ChatTurnKind } from "./chat-protocol.js";
import { formatClock } from "../shared/clock-text.js";
import { isAbortedMarkerError, isAbortNamedError } from "../shared/error-helpers.js";
import { isOverflowError } from "./output-budget.js";
import { detectSiteFromUrl, getSiteCapabilities, normalizeSiteId } from "../shared/site.js";
import { resolveStaticEvidenceProvenance } from "../shared/provenance.js";
import {
  estimateNativeVideoInputTokens,
  resolveNativeVideoRun,
  type NativeVideoContextPayload
} from "./youtube-native-video.js";
import type { L1VideoIndexCacheRecord } from "./long-video-hybrid-types.js";
import type { ThinkingLevelInput } from "./thinking-levels.js";
import type {
  AiContext,
  AiProvider,
  BudgetPlan,
  CaptureCurrentVideoFrame,
  CapturedVideoFrame,
  ChatMessage,
  ConversationSummaryAnchor,
  ImagePart,
  UserChatMessage
} from "./types.js";
import {
  createTranscriptRangeReader,
  type FetchCommentImageFn,
  type FetchDanmakuSummaryFn,
  type FetchHotCommentsFn,
  type ReadTranscriptRangeFn,
  type RequestToolApprovalFn,
  type ToolDescriptor,
  type WebSearchRuntime,
  type ToolStatusPayload
} from "./tool-loop.js";
import type { HttpStreamPort } from "../ports/http-stream.js";
import type { SegmentCacheOps } from "./segment-cache-key-fields.js";

export type { WebSearchRuntime };

export type ChatContext = AiContext;

export interface ChatMsg {
  context?: AiContext;
  history?: ChatMessage[];
  summaryAnchor?: SummaryAnchorLike | null;
  conversationId?: string;
  activeSegmentId?: string;
  budgetState?: ConversationBudgetState;
  prompt?: string;
  thinkingLevel?: ThinkingLevelInput;
  turnKind?: ChatTurnKind;
  transcriptMode?: ChatTranscriptMode;
  nativeVideo?: NativeVideoContextPayload;
  images?: unknown;
  attachments?: unknown;
  [key: string]: unknown;
}

export interface RunLadderChatResult {
  transcriptMode?: ChatTranscriptMode;
}

export type ChatProvider = AiProvider;
export type { ChatEventSink, ChatTranscriptMode, ChatTurnKind, BudgetPlan };

export type StreamChatFn = typeof _streamChat;
export type StreamChatArgs = Parameters<typeof _streamChat>[0];
export type OrchestrateMapReduceFn = typeof _orchestrateMapReduce;
export type ResolveFollowupContextFn = typeof _resolveFollowupContext;

export interface RunLadderChatArgs {
  msg: ChatMsg;
  provider: AiProvider;
  port: ChatEventSink;
  signal: AbortSignal | null;
  webSearch?: WebSearchRuntime;
  captureCurrentVideoFrame?: CaptureCurrentVideoFrame;
  fetchHotComments?: FetchHotCommentsFn;
  fetchCommentImage?: FetchCommentImageFn;
  fetchDanmakuSummary?: FetchDanmakuSummaryFn;
  readTranscriptRange?: ReadTranscriptRangeFn;
  extraTools?: readonly ToolDescriptor<ToolStatusPayload>[];
  requestApproval?: RequestToolApprovalFn;
  takeSteers?: () => Promise<string[]>;
  sessionApprovedKeys?: Set<string>;
  maxToolHops?: number;
}

export interface RunLadderChatDeps {
  indexStore?: SubtitleIndexStore | undefined;
  onRetry?: (error: unknown) => void;
  streamChat?: typeof _streamChat;
  orchestrateMapReduce?: typeof _orchestrateMapReduce;
  resolveFollowupContext?: typeof _resolveFollowupContext;
  buildBudgetPlan?: typeof _buildBudgetPlan;
  askCostGuard: (port: ChatEventSink, message: string) => Promise<unknown>;
  onSummaryAnchor?: (anchor: ConversationSummaryAnchor) => Promise<void>;
  waitForBackground?: () => Promise<ConversationSummaryAnchor | null>;
  onTranscriptMode?: (mode: ChatTranscriptMode) => void;
  onActivity?: () => void;
  pauseIdleTimeout?: () => void;
  loadL1Index?: (context: AiContext) => Promise<L1VideoIndexCacheRecord | null>;
  routeChatCompletion?: typeof ChatCompletionFn;
  routerTimeoutMs?: number;
  agenticUnsupportedModels?: Set<string>;
  segmentCache?: SegmentCacheOps;
  http?: HttpStreamPort;
}

function defaultLoadL1Index(context: AiContext): Promise<L1VideoIndexCacheRecord | null> {
  if (context?.l1Index && typeof context.l1Index === "object") {
    return Promise.resolve(context.l1Index);
  }
  return Promise.resolve(null);
}

function asInteractionAnchorHint(raw: unknown): InteractionAnchorHint | null {
  if (!raw || typeof raw !== "object") {
    return null;
  }
  const obj = raw as Record<string, unknown>;
  if (obj.kind !== "explain-selection") {
    return null;
  }
  const from = Number(obj.from);
  if (!Number.isFinite(from) || from < 0) {
    return null;
  }
  return {
    kind: "explain-selection",
    from,
    ...(typeof obj.lineContent === "string" ? { lineContent: obj.lineContent } : {}),
    ...(typeof obj.selection === "string" ? { selection: obj.selection } : {})
  };
}

export const MAX_TURN_IMAGES = 8;

async function preCaptureVisualFramesIfNeeded(input: {
  userPrompt: string;
  coreTimestamp?: number;
  captureCurrentVideoFrame?: CaptureCurrentVideoFrame;
  userImages?: ImagePart[];
  port: ChatEventSink;
  signal: AbortSignal | null;
  onActivity?: () => void;
}): Promise<{
  finalUserImages?: ImagePart[];
  frameContextNote?: string;
  remainingCaptureFn?: CaptureCurrentVideoFrame;
  initialFramesUsed: number;
}> {
  const { userPrompt, coreTimestamp, captureCurrentVideoFrame, userImages, port, signal, onActivity } = input;
  if (
    !captureCurrentVideoFrame ||
    coreTimestamp === undefined ||
    !Number.isFinite(coreTimestamp) ||
    coreTimestamp < 0 ||
    !doesPromptNeedVisualFrame(userPrompt)
  ) {
    return {
      ...(userImages !== undefined ? { finalUserImages: userImages } : {}),
      ...(captureCurrentVideoFrame !== undefined ? { remainingCaptureFn: captureCurrentVideoFrame } : {}),
      initialFramesUsed: 0
    };
  }

  const targetTime = Math.floor(coreTimestamp);
  const query = formatClock(targetTime, { hours: "auto" });
  const callId = `hybrid-frame-${Date.now()}`;
  onActivity?.();
  port.postMessage({
    type: "tool-status",
    status: "searching",
    tool: "capture_video_frame_at_time",
    query,
    callId,
    targetTime,
    targetTimes: [targetTime],
    generation: 0
  });

  try {
    const rawResult = await captureCurrentVideoFrame(
      { times: [targetTime], spanSeconds: 0, maxFrames: 1 },
      signal ?? undefined
    );
    const frames: CapturedVideoFrame[] = (Array.isArray(rawResult) ? rawResult : [rawResult]).slice(0, 1);
    if (frames.length === 0) {
      throw new Error("未截取到有效画面");
    }
    onActivity?.();
    port.postMessage({
      type: "tool-status",
      status: "done",
      tool: "capture_video_frame_at_time",
      query,
      callId,
      targetTime,
      targetTimes: [targetTime],
      resultCount: frames.length,
      expectedCount: 1,
      frames,
      generation: 0
    });
    const actualTimes = frames.map((f) => formatClock(f.currentTime, { hours: "auto" })).join("、");
    const frameImages = frames.map((f) => f.image);
    const mergedImages = [...(userImages ?? []), ...frameImages].slice(0, MAX_TURN_IMAGES);
    const frameContextNote = `[已联动视频关键帧采样：目标时间点 ${query}，实际截图时间依次为 ${actualTimes}。图片已附带在当前消息中，请结合画面与字幕作答，不要将实际截图时间误述为目标时间点。]`;
    return {
      ...(mergedImages.length > 0 ? { finalUserImages: mergedImages } : {}),
      frameContextNote,
      remainingCaptureFn: captureCurrentVideoFrame,
      initialFramesUsed: frameImages.length
    };
  } catch (e) {
    if (isAbortedMarkerError(e) || isAbortNamedError(e) || signal?.aborted) {
      throw e;
    }
    onActivity?.();
    port.postMessage({
      type: "tool-status",
      status: "failed",
      tool: "capture_video_frame_at_time",
      query,
      callId,
      targetTime,
      targetTimes: [targetTime],
      generation: 0
    });
    return {
      ...(userImages !== undefined ? { finalUserImages: userImages } : {}),
      remainingCaptureFn: captureCurrentVideoFrame,
      initialFramesUsed: 0
    };
  }
}

export async function runLadderChat(
  {
    msg,
    provider,
    port,
    signal,
    webSearch,
    captureCurrentVideoFrame,
    fetchHotComments,
    fetchCommentImage,
    fetchDanmakuSummary,
    readTranscriptRange: customReadTranscriptRange,
    extraTools,
    requestApproval,
    takeSteers,
    sessionApprovedKeys,
    maxToolHops
  }: RunLadderChatArgs,
  deps: RunLadderChatDeps
): Promise<RunLadderChatResult> {
  const streamChat = deps.streamChat ?? _streamChat;
  const orchestrateMapReduce = deps.orchestrateMapReduce ?? _orchestrateMapReduce;
  const resolveFollowupContext = deps.resolveFollowupContext ?? _resolveFollowupContext;
  const buildBudgetPlan = deps.buildBudgetPlan ?? _buildBudgetPlan;
  const loadL1Index = deps.loadL1Index ?? defaultLoadL1Index;
  const { askCostGuard, onActivity, pauseIdleTimeout, onTranscriptMode } = deps;
  const transportOpts = deps.http ? { http: deps.http } : {};

  const reportTranscriptMode = (mode: ChatTranscriptMode): ChatTranscriptMode => {
    onTranscriptMode?.(mode);
    return mode;
  };

  const site = normalizeSiteId(
    msg.context?.site ?? (msg.context?.url ? detectSiteFromUrl(msg.context.url) : undefined)
  );
  const capabilities = getSiteCapabilities(site);
  const effectiveCaptureFrame = capabilities.supportsCurrentFrameCapture ? captureCurrentVideoFrame : undefined;
  const effectiveFetchHotComments = capabilities.supportsHotComments ? fetchHotComments : undefined;
  const effectiveFetchCommentImage = capabilities.supportsHotComments && site === "bilibili" ? fetchCommentImage : undefined;
  const effectiveFetchDanmakuSummary = capabilities.supportsDanmaku ? fetchDanmakuSummary : undefined;

  const userImages = normalizeImageParts(msg.images);
  const userAttachments = normalizeTextAttachmentParts(msg.attachments);
  const interactionAnchor = asInteractionAnchorHint(msg.interactionAnchor);
  const playbackCursorSeconds =
    typeof msg.playbackCursorSeconds === "number" && Number.isFinite(msg.playbackCursorSeconds) && msg.playbackCursorSeconds >= 0
      ? msg.playbackCursorSeconds
      : undefined;
  const rawHistory = Array.isArray(msg.history) ? msg.history : [];
  const userPrompt = msg.prompt || "";
  const { activeRawHistory, anchorText } = sliceActiveHistory(rawHistory, msg.summaryAnchor);
  const promptAndHistoryChars =
    userPrompt.length + (msg.context?.displayedOverview?.length ?? 0) +
    anchorText.length + activeRawHistory.reduce((sum, item) => sum + String(item?.content ?? "").length, 0);
  const guardChatCost = (estimatedCalls: number, estimatedTokens: number, taskLabel: string) =>
    runCostGuard({
      estimatedCalls,
      estimatedTokens,
      taskLabel,
      ask: async (message) => {
        pauseIdleTimeout?.();
        const ok = Boolean(await askCostGuard(port, message));
        if (ok) {
          onActivity?.();
        }
        return ok;
      },
      onDecline: () => {
        port.postMessage({ type: "stopped", reason: "已取消" });
      }
    });

  const nativeVideoRun = resolveNativeVideoRun({
    purpose: "chat",
    site,
    provider,
    ...(msg.nativeVideo !== undefined ? { nativeVideo: msg.nativeVideo } : {}),
    contextUrl: msg.context?.url,
    durationSeconds: msg.context?.videoDuration,
    ...(deps.agenticUnsupportedModels !== undefined
      ? { agenticUnsupportedModels: deps.agenticUnsupportedModels }
      : {})
  });
  if (nativeVideoRun.status === "rejected") {
    port.postMessage({ type: "error", error: nativeVideoRun.error });
    return {};
  }

  const deliveredSteers: UserChatMessage[] = [];
  const steering = takeSteers && {
    delivered: deliveredSteers,
    take: async () => {
      const batch = (await takeSteers()).map((content): UserChatMessage => ({ role: "user", content }));
      deliveredSteers.push(...batch);
      return batch;
    }
  };
  const sharedAgentToolOpts = {
    ...(deps.onRetry ? { onRetry: deps.onRetry } : {}),
    ...(msg.conversationId ? { conversationId: msg.conversationId } : {}),
    ...(isGeneralMainStreamId(msg.conversationId) && msg.activeSegmentId ? { segmentId: msg.activeSegmentId } : {}),
    ...(deps.waitForBackground ? { waitForBackground: deps.waitForBackground } : {}),
    ...(msg.budgetState ? { budgetState: msg.budgetState } : {}),
    ...(deps.onSummaryAnchor ? { onSummaryAnchor: deps.onSummaryAnchor } : {}),
    ...(steering ? { steering } : {}),
    ...(extraTools?.length ? { extraTools } : {}),
    ...(requestApproval !== undefined ? { requestApproval } : {}),
    ...(sessionApprovedKeys !== undefined ? { sessionApprovedKeys } : {}),
    ...(maxToolHops !== undefined ? { maxToolHops } : {}),
    ...(pauseIdleTimeout !== undefined ? { onApprovalPause: pauseIdleTimeout } : {}),
    ...(onActivity !== undefined ? { onApprovalResume: onActivity } : {})
  };

  if (nativeVideoRun.status === "active") {
    const nativeTokens = estimateNativeVideoInputTokens(
      nativeVideoRun.plan,
      nativeVideoRun.payload.durationSeconds ?? msg.context?.videoDuration
    );
    const nativeDeclined = await guardChatCost(
      1,
      nativeTokens + estimateTokensFromChars(provider, promptAndHistoryChars),
      "当前视频较长，进行「AI 对话」原生看片分析"
    );
    if (nativeDeclined) {
      return {};
    }
    await streamChat({
      provider,
      context: msg.context || {},
      nativeVideo: nativeVideoRun.payload,
      ...(deps.agenticUnsupportedModels !== undefined
        ? { agenticUnsupportedModels: deps.agenticUnsupportedModels }
        : {}),
      ...(playbackCursorSeconds !== undefined ? { playbackCursorSeconds } : {}),
      userPrompt,
      ...(msg.turnKind !== undefined ? { turnKind: msg.turnKind } : {}),
      history: rawHistory,
      ...(msg.summaryAnchor !== undefined ? { summaryAnchor: msg.summaryAnchor } : {}),
      ...(userImages !== undefined ? { userImages } : {}),
      ...(userAttachments !== undefined ? { userAttachments } : {}),
      ...(msg.thinkingLevel !== undefined ? { thinkingLevel: msg.thinkingLevel } : {}),
      port,
      ...(signal !== undefined ? { signal } : {}),
      ...(onActivity !== undefined ? { onActivity } : {}),
      ...(webSearch !== undefined ? { webSearch } : {}),
      ...(effectiveFetchHotComments !== undefined ? { fetchHotComments: effectiveFetchHotComments } : {}),
      ...(effectiveFetchCommentImage !== undefined ? { fetchCommentImage: effectiveFetchCommentImage } : {}),
      ...(effectiveFetchDanmakuSummary !== undefined ? { fetchDanmakuSummary: effectiveFetchDanmakuSummary } : {}),
      ...sharedAgentToolOpts,
      ...transportOpts
    });
    return {};
  }

  const rawBody = Array.isArray(msg.context?.subtitleBody) ? msg.context.subtitleBody : [];
  const readTranscriptRange =
    customReadTranscriptRange ?? (rawBody.length > 0 ? createTranscriptRangeReader(rawBody) : undefined);
  const plan = buildBudgetPlan({
    body: rawBody,
    chapters: Array.isArray(msg.context?.chapters) ? msg.context.chapters : []
  });

  const isFirstTurn = rawHistory.length === 0;
  const explicitTranscriptMode: ChatTranscriptMode | undefined =
    msg.transcriptMode === "full" || msg.transcriptMode === "hybrid" ? msg.transcriptMode : undefined;
  const firstUserMsg = rawHistory.find((m) => m?.role === "user");
  const historyStartedWithMacroSummary =
    !isFirstTurn &&
    Boolean(firstUserMsg && isMacroSummaryTurn({ userPrompt: firstUserMsg.content, isFirstTurn: true }));
  const currentIsMacroSummary = isMacroSummaryTurn({
    ...(msg.turnKind !== undefined ? { turnKind: msg.turnKind } : {}),
    userPrompt,
    isFirstTurn
  });
  const withinFullBudget = plan.mode !== "map-reduce" && plan.totalChars <= MATERIAL_BUDGET_CHARS;
  const isProtectedFullSession =
    withinFullBudget &&
    (currentIsMacroSummary ||
      explicitTranscriptMode === "full" ||
      (explicitTranscriptMode === undefined && historyStartedWithMacroSummary));

  const runFullStreamTurn = async (): Promise<RunLadderChatResult> => {
    const singleTurnDeclined = await guardChatCost(
      1,
      estimateTokensFromChars(provider, plan.totalChars + promptAndHistoryChars),
      "当前视频较长，进行「AI 对话」全片分析"
    );
    if (singleTurnDeclined) {
      return {};
    }
    const mode = reportTranscriptMode("full");
    try {
      await streamChat({
        provider,
        context: msg.context || {},
        userPrompt,
        ...(msg.turnKind !== undefined ? { turnKind: msg.turnKind } : {}),
        history: rawHistory,
        ...(msg.summaryAnchor !== undefined ? { summaryAnchor: msg.summaryAnchor } : {}),
        ...(userImages !== undefined ? { userImages } : {}),
        ...(userAttachments !== undefined ? { userAttachments } : {}),
        ...(msg.thinkingLevel !== undefined ? { thinkingLevel: msg.thinkingLevel } : {}),
        port,
        ...(signal !== undefined ? { signal } : {}),
        ...(onActivity !== undefined ? { onActivity } : {}),
        ...(webSearch !== undefined ? { webSearch } : {}),
        ...(effectiveCaptureFrame !== undefined ? { captureCurrentVideoFrame: effectiveCaptureFrame } : {}),
        ...(effectiveFetchHotComments !== undefined ? { fetchHotComments: effectiveFetchHotComments } : {}),
        ...(effectiveFetchCommentImage !== undefined ? { fetchCommentImage: effectiveFetchCommentImage } : {}),
        ...(effectiveFetchDanmakuSummary !== undefined ? { fetchDanmakuSummary: effectiveFetchDanmakuSummary } : {}),
        ...(readTranscriptRange !== undefined ? { readTranscriptRange } : {}),
        ...sharedAgentToolOpts,
        ...transportOpts
      });
    } catch (e) {
      if (!isOverflowError(e)) {
        throw e;
      }
      if (!msg.context?.subtitleBody?.length || msg.context.isVideoContext === false) {
        port.postMessage({ type: "error", error: "本轮内容超出模型上下文，请缩短问题、减少附件或切换到更大窗口的模型。" });
        return {};
      }
      const overflowEstimatedCalls =
        plan.estimatedCalls > 1
          ? plan.estimatedCalls
          : plan.totalChars > 0
            ? Math.max(2, Math.ceil(plan.totalChars / SEGMENT_INPUT_CHARS) + 1)
            : 1;
      const overflowDeclined = await guardChatCost(
        overflowEstimatedCalls,
        estimateTokensFromChars(provider, plan.totalChars),
        "当前内容超出模型上下文，转入「AI 对话」分段归并分析"
      );
      if (overflowDeclined) {
        return {};
      }
      pauseIdleTimeout?.();
      if (webSearch) {
        port.postMessage({ type: "notice", data: "超长内容归约中，本轮不联网" });
      }
      await orchestrateMapReduce({
        provider,
        context: msg.context || {},
        plan: null,
        ...(deliveredSteers.length ? { deliveredSteers } : {}),
        port,
        ...(signal !== undefined ? { signal } : {}),
        ...(msg.thinkingLevel !== undefined ? { thinkingLevel: msg.thinkingLevel } : {}),
        ...(deps.segmentCache !== undefined ? { segmentCache: deps.segmentCache } : {}),
        ...transportOpts,
        onProgress: function (notice: string) {
          port.postMessage({ type: "notice", data: notice });
        }
      });
    }
    return { transcriptMode: mode };
  };

  if (isProtectedFullSession) {
    return await runFullStreamTurn();
  }

  const { subtitleKey: subtitleCacheKey, lines: l0Lines } = resolveCachedL0SubtitleLines(rawBody, {
    signature: msg.context?.signature ?? msg.context?.l1Index?.subtitleSignature,
    bvid: msg.context?.bvid ?? msg.context?.l1Index?.bvid,
    cid: msg.context?.cid ?? msg.context?.l1Index?.cid
  });
  const isLongVideo = plan.mode === "map-reduce" || isLongVideoForHybridChat(l0Lines, msg.context, plan.totalChars);
  const isLocalHybridCandidate =
    plan.totalChars >= LOCAL_HYBRID_MIN_CHARS || explicitTranscriptMode === "hybrid";

  const runHybridStreamTurn = async (args: {
    baseContext: ChatContext;
    l1Index: L1VideoIndexCacheRecord | null;
    compressedSummaryMarkdown?: string;
  }): Promise<RunLadderChatResult> => {
    const mode = reportTranscriptMode("hybrid");
    const staticProvenance = resolveStaticEvidenceProvenance(
      Array.isArray(args.baseContext.subtitleBody) && args.baseContext.subtitleBody.length > 0
        ? args.baseContext
        : msg.context ?? args.baseContext
    );
    const resolution = await resolveLongVideoHybridContext({
      indexStore: deps.indexStore,
      context: {
        ...args.baseContext,
        subtitleSource: staticProvenance.subtitleSource,
        timestampsReliable: staticProvenance.timestampsReliable
      },
      userPrompt,
      history: rawHistory,
      l1Index: args.l1Index,
      preNormalizedLines: l0Lines,
      subtitleCacheKey,
      ...(args.compressedSummaryMarkdown !== undefined ? { compressedSummaryMarkdown: args.compressedSummaryMarkdown } : {}),
      ...(interactionAnchor !== undefined ? { interactionAnchor } : {}),
      ...(playbackCursorSeconds !== undefined ? { playbackCursorSeconds } : {}),
      provider,
      ...(signal !== undefined ? { signal } : {}),
      ...(deps.routeChatCompletion !== undefined ? { routeChatCompletion: deps.routeChatCompletion } : {}),
      ...(deps.routerTimeoutMs !== undefined ? { routerTimeoutMs: deps.routerTimeoutMs } : {}),
      ...transportOpts
    });
    const coreTimestamp =
      resolution.mode === "direct-answer" || !staticProvenance.timestampsReliable
        ? undefined
        : resolution.coreTimestamp;
    const visual = capabilities.supportsHistoricalFrameCapture
      ? await preCaptureVisualFramesIfNeeded({
          userPrompt,
          ...(coreTimestamp !== undefined ? { coreTimestamp } : {}),
          ...(effectiveCaptureFrame !== undefined ? { captureCurrentVideoFrame: effectiveCaptureFrame } : {}),
          ...(userImages !== undefined ? { userImages } : {}),
          port,
          signal: signal ?? null,
          ...(onActivity !== undefined ? { onActivity } : {})
        })
      : {
          ...(userImages !== undefined ? { finalUserImages: userImages } : {}),
          ...(effectiveCaptureFrame !== undefined ? { remainingCaptureFn: effectiveCaptureFrame } : {}),
          initialFramesUsed: 0
        };
    const resolvedContextSite = args.baseContext.site ?? msg.context?.site;
    const { compressedSummaryMarkdown: existingSummary, ...baseWithoutSummary } = args.baseContext;
    const hybridContext: ChatContext = {
      ...baseWithoutSummary,
      ...(resolvedContextSite !== undefined ? { site: resolvedContextSite } : {}),
      subtitleSource: staticProvenance.subtitleSource,
      timestampsReliable: staticProvenance.timestampsReliable,
      ...(resolution.staticDirectoryMarkdown ? { staticDirectoryMarkdown: resolution.staticDirectoryMarkdown } : {}),
      hybridRetrievalMarkdown: resolution.hybridRetrievalMarkdown,
      ...(visual.frameContextNote ? { frameContextNote: visual.frameContextNote } : {}),
      ...(!resolution.hybridRetrievalMarkdown && existingSummary !== undefined
        ? { compressedSummaryMarkdown: existingSummary }
        : {}),
      subtitleBody: []
    };
    try {
      await streamChat({
        provider,
        context: hybridContext,
        userPrompt,
        ...(msg.turnKind !== undefined ? { turnKind: msg.turnKind } : {}),
        history: rawHistory,
        ...(msg.summaryAnchor !== undefined ? { summaryAnchor: msg.summaryAnchor } : {}),
        ...(visual.finalUserImages !== undefined ? { userImages: visual.finalUserImages } : {}),
        ...(userAttachments !== undefined ? { userAttachments } : {}),
        ...(msg.thinkingLevel !== undefined ? { thinkingLevel: msg.thinkingLevel } : {}),
        port,
        ...(signal !== undefined ? { signal } : {}),
        ...(onActivity !== undefined ? { onActivity } : {}),
        ...(webSearch !== undefined ? { webSearch } : {}),
        ...(visual.remainingCaptureFn !== undefined ? { captureCurrentVideoFrame: visual.remainingCaptureFn } : {}),
        ...(visual.initialFramesUsed > 0 ? { initialFramesUsed: visual.initialFramesUsed } : {}),
        ...(effectiveFetchHotComments !== undefined ? { fetchHotComments: effectiveFetchHotComments } : {}),
        ...(effectiveFetchCommentImage !== undefined ? { fetchCommentImage: effectiveFetchCommentImage } : {}),
        ...(effectiveFetchDanmakuSummary !== undefined ? { fetchDanmakuSummary: effectiveFetchDanmakuSummary } : {}),
        ...(readTranscriptRange !== undefined ? { readTranscriptRange } : {}),
        ...sharedAgentToolOpts,
        ...transportOpts
      });
    } catch (e) {
      if (!isOverflowError(e)) {
        throw e;
      }
      port.postMessage({ type: "error", error: "追问内容仍超出上下文预算，请换个更具体的问题重试" });
    }
    return { transcriptMode: mode };
  };

  if ((isLongVideo || isLocalHybridCandidate) && l0Lines.length > 0) {
    const fastPathPlan = detectInteractionAnchorPlan({
      userPrompt,
      ...(interactionAnchor !== undefined ? { interactionAnchor } : {}),
      ...(playbackCursorSeconds !== undefined ? { playbackCursorSeconds } : {}),
      chapters: Array.isArray(msg.context?.chapters) ? msg.context.chapters : []
    });
    if (fastPathPlan) {
      const l1Index = await loadL1Index(msg.context || {}).catch(() => null);
      return await runHybridStreamTurn({
        baseContext: msg.context || {},
        l1Index
      });
    }
  }

  if (plan.mode === "map-reduce") {
    if (l0Lines.length > 0) {
      const [l1Index, followupContext] = await Promise.all([
        loadL1Index(msg.context || {}).catch(() => null),
        rawHistory.length > 0
          ? resolveFollowupContext({
              context: msg.context || {},
              plan,
              history: rawHistory
            })
          : Promise.resolve(null)
      ]);
      if (
        l1Index ||
        followupContext ||
        explicitTranscriptMode === "hybrid" ||
        (!currentIsMacroSummary && plan.totalChars > MATERIAL_BUDGET_CHARS)
      ) {
        return await runHybridStreamTurn({
          baseContext: followupContext ?? (msg.context || {}),
          l1Index,
          compressedSummaryMarkdown: followupContext
            ? String(followupContext.compressedSummaryMarkdown || "")
            : ""
        });
      }
    }

    const declined = await guardChatCost(
      plan.estimatedCalls,
      estimateTokensFromChars(provider, plan.totalChars),
      "当前视频较长，进行「AI 对话」全片分析"
    );
    if (declined) {
      return {};
    }

    pauseIdleTimeout?.();
    if (webSearch) {
      port.postMessage({ type: "notice", data: "超长内容归约中，本轮不联网" });
    }
    await orchestrateMapReduce({
      provider,
      context: msg.context || {},
      plan,
      port,
      ...(signal !== undefined ? { signal } : {}),
      ...(msg.thinkingLevel !== undefined ? { thinkingLevel: msg.thinkingLevel } : {}),
      ...(deps.segmentCache !== undefined ? { segmentCache: deps.segmentCache } : {}),
      ...transportOpts,
      onProgress: function (notice: string) {
        port.postMessage({ type: "notice", data: notice });
      }
    });
    return {};
  }

  if ((isLongVideo || isLocalHybridCandidate) && l0Lines.length > 0) {
    const l1Index = await loadL1Index(msg.context || {}).catch(() => null);
    if (l1Index || isLocalHybridCandidate) {
      return await runHybridStreamTurn({
        baseContext: msg.context || {},
        l1Index
      });
    }
  }

  return await runFullStreamTurn();
}
