import { bgFetchJson } from "../bilibili/gateway-core.js";
import { fetchHotCommentsResultJson } from "../bilibili/hot-comments.js";
import { logInfo, shouldDebugLog } from "../shared/logging.js";
import { consumeRuntimeLastError, safePostMessage, sendRuntimeMessagePromise } from "../shared/messaging.js";
import { detectSiteFromUrl, getSiteCapabilities, normalizeSiteId } from "../shared/site.js";
import { normalizeHotCommentsStatus } from "../shared/video-dto.js";
import {
  checkHostPermissionFromOffscreen,
  HOST_INVALID_ORIGIN_HINT,
  HOST_PERMISSION_HINT
} from "../core/host-permissions.js";
import { canAttemptNativeWebSearch } from "../ai/native-web-search.js";
import { resolveNativeVideoRun } from "../ai/youtube-native-video.js";
import {
  createNativeOnlyWebSearchRuntime,
  resolveWebSearchRuntime,
  SEARCH_NOT_CONFIGURED_NOTICE,
  type WebSearchRuntimeResolution
} from "../search/search-runtime.js";
import type {
  CapturedVideoFrame,
  ConversationSummaryAnchor,
  ImagePart,
  VideoFrameCaptureRequest
} from "../ai/types.js";
import {
  isVideoFrameDetail,
  isVideoFrameQualityWarning,
  normalizeVideoFrameResolution
} from "../shared/video-frame-detail.js";
import type { ChatCompactHistoryResultEvent, ChatPortMessage, ChatTranscriptMode } from "../chat/protocol.js";
import type {
  OffscreenChatMessage,
  OffscreenChatPortMessage,
  OffscreenCompactHistoryMessage,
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
    Number.isFinite(value.currentTime)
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

function isOffscreenChatMessage(raw: Record<string, unknown>): raw is OffscreenChatMessage {
  return (
    raw.action === "chat" &&
    (raw.providerId === undefined || typeof raw.providerId === "string") &&
    (raw.model === undefined || typeof raw.model === "string") &&
    (raw.conversationId === undefined || typeof raw.conversationId === "string") &&
    (raw.webSearchEnabled === undefined || typeof raw.webSearchEnabled === "boolean") &&
    (raw.videoFrameToolEnabled === undefined || typeof raw.videoFrameToolEnabled === "boolean") &&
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
  return {
    updated: Boolean(resp.updated),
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
      } as T);
    }
  };
}

export function attachOffscreenChatPort(
  port: chrome.runtime.Port,
  deps: AttachOffscreenChatPortDeps
): void {
  const streamIdleTimeoutMs = deps.streamIdleTimeoutMs ?? DEFAULT_STREAM_IDLE_TIMEOUT_MS;

  let currentChatGeneration = 0;
  let activeGeneration = 0;
  let activeAbortController: AbortController | null = null;
  let pendingCostGuard: { resolve: (value: boolean) => void; generation: number } | null = null;
  let pendingVideoFrame: {
    requestId: string;
    generation: number;
    port: PostMessagePort;
    resolve: (frame: CapturedVideoFrame | CapturedVideoFrame[]) => void;
    reject: (error: Error) => void;
  } | null = null;
  let idleTimeoutId: ReturnType<typeof setTimeout> | null = null;
  let idleTimeoutGeneration = 0;

  function clearIdleTimeout(generation?: number): void {
    if (generation !== undefined && generation !== idleTimeoutGeneration) {
      return;
    }
    if (idleTimeoutId) {
      clearTimeout(idleTimeoutId);
      idleTimeoutId = null;
    }
    idleTimeoutGeneration = 0;
  }

  function abortActiveRequest(): void {
    if (pendingCostGuard) {
      const resolve = pendingCostGuard.resolve;
      pendingCostGuard = null;
      resolve(false);
    }
    if (pendingVideoFrame) {
      const pending = pendingVideoFrame;
      pendingVideoFrame = null;
      safePostMessage(pending.port, { type: "video-frame-cancel", requestId: pending.requestId });
      pending.reject(new Error("截图请求已中止"));
    }
    if (activeAbortController && !activeAbortController.signal.aborted) {
      activeAbortController.abort();
    }
    activeAbortController = null;
    activeGeneration = 0;
    clearIdleTimeout();
  }

  function armIdleTimeout(
    generation: number,
    abortController: AbortController,
    targetPort: PostMessagePort
  ): void {
    if (generation !== activeGeneration || abortController.signal.aborted) {
      return;
    }
    clearIdleTimeout(generation);
    idleTimeoutGeneration = generation;
    idleTimeoutId = setTimeout(() => {
      if (generation === activeGeneration && !abortController.signal.aborted) {
        abortActiveRequest();
        targetPort.postMessage({
          type: "error",
          error: "请求超时（90 秒未返回任何数据），已自动中断"
        });
      }
    }, streamIdleTimeoutMs);
  }

  function clearActiveRequestState(generation?: number): void {
    if (generation !== undefined && generation !== activeGeneration) {
      return;
    }
    activeAbortController = null;
    activeGeneration = 0;
  }

  function askCostGuard(targetPort: PostMessagePort, message: string, generation: number): Promise<boolean> {
    return new Promise<boolean>((resolve) => {
      pendingCostGuard = { resolve, generation };
      targetPort.postMessage({ type: "cost-guard", data: { message } });
    });
  }

  function requestVideoFrame(
    targetPort: PostMessagePort,
    generation: number,
    request?: VideoFrameCaptureRequest
  ): Promise<CapturedVideoFrame | CapturedVideoFrame[]> {
    return new Promise((resolve, reject) => {
      if (generation !== activeGeneration || activeAbortController?.signal.aborted || pendingVideoFrame) {
        reject(new Error("当前无法发起截图请求"));
        return;
      }
      const requestId = `video-frame-${generation}-${Date.now()}`;
      pendingVideoFrame = { requestId, generation, port: targetPort, resolve, reject };
      try {
        const requestFields =
          typeof request === "number"
            ? { targetTime: request }
            : request !== undefined && "times" in request
              ? {
                  ...(request.times.length > 0 ? { targetTime: request.times[0] } : {}),
                  times: [...request.times],
                  ...(request.spanSeconds !== undefined ? { spanSeconds: request.spanSeconds } : {}),
                  ...(request.maxFrames !== undefined ? { maxFrames: request.maxFrames } : {}),
                  ...(request.detail !== undefined ? { detail: request.detail } : {})
                }
              : request !== undefined && request.detail !== undefined
                ? { detail: request.detail }
                : {};
        targetPort.postMessage({
          type: "video-frame-request",
          requestId,
          ...requestFields
        });
      } catch (error) {
        pendingVideoFrame = null;
        reject(error instanceof Error ? error : new Error(String(error)));
      }
    });
  }

  async function resolveSearchRuntime(signal?: AbortSignal | null): Promise<WebSearchRuntimeResolution> {
    return resolveWebSearchRuntime(signal ?? activeAbortController?.signal ?? null);
  }

  async function resolveProviderWithKey(
    targetPort: PostMessagePort,
    providerId: string | undefined,
    generation?: number
  ) {
    const resp = await sendRuntimeMessagePromise({
      type: "resolve-ai-provider",
      ...(providerId !== undefined ? { providerId } : {})
    });
    if (generation !== undefined && generation !== activeGeneration) {
      return { error: true as const };
    }
    if (!resp?.ok) {
      targetPort.postMessage({ type: "error", error: resp?.error || "解析 AI 平台配置失败" });
      return { error: true as const };
    }
    if (!resp.provider) {
      targetPort.postMessage({ type: "error", error: "解析 AI 平台配置失败" });
      return { error: true as const };
    }
    const apiKey = String(resp.apiKey || "").trim();
    return { provider: { ...resp.provider, apiKey }, apiKey };
  }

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
      safePostMessage(port, {
        type: "compact-history-result",
        conversationId,
        ok: false
      } satisfies ChatCompactHistoryResultEvent);
      return;
    }

    const runWithLease = deps.withTask ?? (<T>(run: () => Promise<T>) => run());
    const patchAnchor = deps.patchSummaryAnchor ?? defaultPatchSummaryAnchorViaBackground;
    const loadCompaction =
      deps.loadCompaction ?? (async () => (await import("../ai/ladder.js")).runConversationCompaction);

    await runWithLease(async () => {
      try {
        const resp = await sendRuntimeMessagePromise({
          type: "resolve-ai-provider",
          ...(msg.providerId !== undefined ? { providerId: msg.providerId } : {})
        });
        if (!resp?.ok || !resp.provider) {
          safePostMessage(port, {
            type: "compact-history-result",
            conversationId,
            ok: false
          } satisfies ChatCompactHistoryResultEvent);
          return;
        }
        const apiKey = String(resp.apiKey || "").trim();
        const permission = await checkHostPermissionFromOffscreen(resp.provider.baseUrl);
        if (!permission.granted) {
          safePostMessage(port, {
            type: "compact-history-result",
            conversationId,
            ok: false
          } satisfies ChatCompactHistoryResultEvent);
          return;
        }
        const runConversationCompaction = await loadCompaction();
        const anchor = await runConversationCompaction({
          provider: {
            ...resp.provider,
            apiKey,
            ...(msg.model ? { model: String(msg.model) } : {}),
            sessionId: conversationId
          },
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
          safePostMessage(port, {
            type: "compact-history-result",
            conversationId,
            ok: false
          } satisfies ChatCompactHistoryResultEvent);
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
        const resolvedAnchor: ConversationSummaryAnchor | undefined =
          patchResult.summaryAnchor ?? (patchResult.updated ? anchor : undefined);
        safePostMessage(port, {
          type: "compact-history-result",
          conversationId,
          ok: true,
          updated: patchResult.updated,
          ...(resolvedAnchor ? { summaryAnchor: resolvedAnchor } : {})
        } satisfies ChatCompactHistoryResultEvent);
      } catch {
        safePostMessage(port, {
          type: "compact-history-result",
          conversationId,
          ok: false
        } satisfies ChatCompactHistoryResultEvent);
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
        abortActiveRequest();
        return;
      case "cost-guard-confirm":
        if (pendingCostGuard) {
          const { resolve, generation } = pendingCostGuard;
          pendingCostGuard = null;
          resolve(generation === activeGeneration ? msg.ok !== false : false);
        }
        return;
      case "video-frame-result":
        if (pendingVideoFrame?.requestId === msg.requestId) {
          const pending = pendingVideoFrame;
          pendingVideoFrame = null;
          if (pending.generation !== activeGeneration) {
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

    abortActiveRequest();
    const generation = ++currentChatGeneration;
    const requestController = new AbortController();
    activeAbortController = requestController;
    activeGeneration = generation;

    try {
      const webSearchRequested = msg.webSearchEnabled === true;
      const [resolved, runLadderChat, searchResolution] = await Promise.all([
        resolveProviderWithKey(ackedPort, msg.providerId, generation),
        deps.loadLadder(),
        webSearchRequested ? resolveSearchRuntime(requestController.signal) : Promise.resolve(undefined)
      ]);
      if (generation !== activeGeneration || requestController.signal.aborted) {
        return;
      }
      const searchRuntime: WebSearchRuntimeResolution["runtime"] = searchResolution?.runtime;
      if (resolved.error) {
        clearActiveRequestState(generation);
        return;
      }
      const { provider, apiKey } = resolved;
      const effectiveModel = msg.model ? String(msg.model) : provider.model;
      const nativeWebSearchAvailable =
        webSearchRequested &&
        canAttemptNativeWebSearch({
          protocol: provider.protocol,
          baseUrl: provider.baseUrl,
          model: effectiveModel,
          apiKey
        });
      const effectiveWebSearch =
        searchRuntime ??
        (nativeWebSearchAvailable
          ? createNativeOnlyWebSearchRuntime(searchResolution?.notice ?? SEARCH_NOT_CONFIGURED_NOTICE)
          : undefined);
      if (webSearchRequested && !effectiveWebSearch) {
        ackedPort.postMessage({
          type: "notice",
          data: searchResolution?.notice ?? SEARCH_NOT_CONFIGURED_NOTICE
        });
      }

      const permission = await checkHostPermissionFromOffscreen(provider?.baseUrl);
      if (!permission.granted) {
        throw new Error(permission.status === "invalid-origin" ? HOST_INVALID_ORIGIN_HINT : HOST_PERMISSION_HINT);
      }

      if (generation !== activeGeneration || requestController.signal.aborted) {
        return;
      }

      armIdleTimeout(generation, requestController, ackedPort);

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
        clearActiveRequestState(generation);
        return;
      }
      const isNativeVideoActive = nativeVideoRun.status === "active";

      await runLadderChat(
        {
          msg,
          provider: {
            ...provider,
            apiKey,
            ...(msg.model ? { model: String(msg.model) } : {}),
            ...(msg.conversationId ? { sessionId: String(msg.conversationId) } : {})
          },
          port: ackedPort,
          signal: requestController.signal,
          ...(effectiveWebSearch ? { webSearch: effectiveWebSearch } : {}),
          ...(!isNativeVideoActive && msg.videoFrameToolEnabled === true && chatCaps.supportsCurrentFrameCapture
            ? { captureCurrentVideoFrame: (request?: VideoFrameCaptureRequest) => requestVideoFrame(ackedPort, generation, request) }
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
              : {})
        },
        {
          askCostGuard: (costPort, message) => askCostGuard(costPort, message, generation),
          onTranscriptMode: (mode) => {
            resolvedTranscriptMode = mode;
          },
          onActivity: () => {
            armIdleTimeout(generation, requestController, ackedPort);
          },
          pauseIdleTimeout: () => {
            clearIdleTimeout(generation);
          }
        }
      );
    } catch (e) {
      if (generation !== activeGeneration || requestController.signal.aborted) {
        return;
      }
      ackedPort.postMessage({
        type: "error",
        error: e instanceof Error && e.message ? e.message : String(e)
      });
    } finally {
      clearIdleTimeout(generation);
      clearActiveRequestState(generation);
    }
  });

  port.onDisconnect.addListener(() => {
    consumeRuntimeLastError();
    if (pendingCostGuard) {
      const resolve = pendingCostGuard.resolve;
      pendingCostGuard = null;
      resolve(false);
    }
    abortActiveRequest();
    clearIdleTimeout();
    clearActiveRequestState();
  });
}
