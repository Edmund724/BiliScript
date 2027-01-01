import { sendRuntimeMessage } from "../shared/messaging.js";
import type { SUBTITLE_LIBRARY_PORTS, SubtitleLibraryPort } from "../shared/messaging-protocol.js";
import {
  base64ToChatImageBlob,
  chatImageBlobToBase64,
  chatImageDataUrlToParts,
  chatImageToDataUrl,
  type AiArtifactRecord,
  type AiArtifactWriteResult,
  type ChatImageRecord,
  type ChatImageWriteResult,
  type PatchConversationSummaryAnchorResult,
  type PutChatImageInput,
  type SubtitleIdbStore,
  type SubtitleStoreWriteResult
} from "./idb-leaf.js";
import type { LiveTextToolRecord } from "../live/live-text-tool-records.js";
import {
  configureSubtitleCacheStoreForTests,
  getDirectSubtitleStoreIfAvailable,
  getSubtitleStoreOverrideForTests,
  registerSubtitleStoreResetHookForTests,
  resetSubtitleStoreClientForTests,
  resolveDirectSubtitleStore,
  setSubtitleCacheWriteInterceptorForTests
} from "./direct-store.js";
import type {
  SubtitleCacheMessage,
  SubtitleCacheOkResponse,
  SubtitleCacheOp,
  SubtitleCacheOpResponse,
  WireChatImageRecord
} from "../shared/messaging-protocol.js";

export {
  configureSubtitleCacheStoreForTests,
  registerSubtitleStoreResetHookForTests,
  resetSubtitleStoreClientForTests,
  resolveDirectSubtitleStore,
  setSubtitleCacheWriteInterceptorForTests
};

function isHttpPageContext(): boolean {
  if (typeof window === "undefined") return false;
  const protocol = String(window.location?.protocol || "").toLowerCase();
  return protocol === "http:" || protocol === "https:";
}

function isExtensionPageContext(): boolean {
  if (typeof window === "undefined") return false;
  const protocol = String(window.location?.protocol || "").toLowerCase();
  return (
    protocol === "chrome-extension:" ||
    protocol === "moz-extension:" ||
    protocol === "extension:" ||
    protocol === "extensions:"
  );
}

function isRpcClientPageContext(): boolean {
  if (isHttpPageContext()) return true;
  return isExtensionPageContext() && !getDirectSubtitleStoreIfAvailable();
}

function isInvalidatedRpcClientContext(): boolean {
  return (
    isRpcClientPageContext() &&
    !getSubtitleStoreOverrideForTests() &&
    !getDirectSubtitleStoreIfAvailable() &&
    typeof __BILISCRIPT_TARGET__ !== "undefined" &&
    !shouldRouteViaBackground()
  );
}

export function shouldRouteViaBackground(): boolean {
  if (getSubtitleStoreOverrideForTests()) return false;
  if (typeof chrome === "undefined" || typeof chrome.runtime?.sendMessage !== "function") return false;
  return isRpcClientPageContext();
}

type SubtitleCacheHandledResponse<K extends SubtitleCacheOp> =
  | SubtitleCacheOkResponse<K>
  | { ok: false; handled: true; error?: string };

type SubtitleRpcOutcome<K extends SubtitleCacheOp> =
  | { status: "handled"; response: SubtitleCacheHandledResponse<K> }
  | { status: "unhandled" }
  | { status: "error"; error: Error };

function isHandledSubtitleResponse<K extends SubtitleCacheOp>(
  response: SubtitleCacheOpResponse<K> | null | undefined
): response is SubtitleCacheHandledResponse<K> {
  return Boolean(response && response.handled === true);
}

async function resolveFallbackSubtitleStore(): Promise<SubtitleIdbStore | null> {
  const existing = getDirectSubtitleStoreIfAvailable();
  if (existing) return existing;
  if (typeof __BILISCRIPT_TARGET__ === "undefined") {
    const mod = await import("./idb-store.js");
    return getDirectSubtitleStoreIfAvailable() ?? mod.defaultSubtitleIdbStore;
  }
  return null;
}

async function requireFallbackSubtitleStore(): Promise<SubtitleIdbStore> {
  if (isInvalidatedRpcClientContext()) {
    throw new Error("Extension context invalidated.");
  }
  const store = await resolveFallbackSubtitleStore();
  if (!store) {
    return resolveDirectSubtitleStore();
  }
  return store;
}

async function sendSubtitleStoreRpcDetailed<M extends SubtitleCacheMessage>(
  message: M
): Promise<SubtitleRpcOutcome<M["op"]>> {
  if (!shouldRouteViaBackground()) {
    if (isInvalidatedRpcClientContext()) {
      return { status: "error", error: new Error("Extension context invalidated.") };
    }
    return { status: "unhandled" };
  }
  try {
    const response = await sendRuntimeMessage(message);
    if (isHandledSubtitleResponse<M["op"]>(response)) {
      return { status: "handled", response };
    }
    return { status: "unhandled" };
  } catch (err) {
    return { status: "error", error: err instanceof Error ? err : new Error(String(err)) };
  }
}

async function callSubtitleStoreRpcOrFallback<M extends SubtitleCacheMessage, T>(
  message: M,
  onHandled: (response: SubtitleCacheOkResponse<M["op"]>) => T,
  onUnhandled: (fallbackStore: SubtitleIdbStore) => Promise<T>,
  fallbackErrorMessage: string
): Promise<T> {
  const outcome = await sendSubtitleStoreRpcDetailed(message);
  if (outcome.status === "handled") {
    if (!outcome.response.ok) throw new Error(outcome.response.error || fallbackErrorMessage);
    return onHandled(outcome.response);
  }
  if (outcome.status === "error") throw outcome.error;
  const fallbackStore = await resolveFallbackSubtitleStore();
  if (!fallbackStore) throw new Error(fallbackErrorMessage);
  return onUnhandled(fallbackStore);
}

type TrackWriteOp = "put-raw" | "put-segmented" | "upsert-translated";

async function callSubtitleStoreWriteOrFallback<
  M extends Extract<SubtitleCacheMessage, { op: TrackWriteOp }>
>(
  message: M,
  onUnhandled: (fallbackStore: SubtitleIdbStore) => Promise<SubtitleStoreWriteResult>,
  fallbackErrorMessage: string
): Promise<SubtitleStoreWriteResult> {
  const outcome = await sendSubtitleStoreRpcDetailed(message);
  if (outcome.status === "handled") return toRpcWriteResult(outcome.response, fallbackErrorMessage);
  if (outcome.status === "error") return { ok: false, evictedIds: [], error: outcome.error };
  const fallbackStore = await resolveFallbackSubtitleStore();
  if (!fallbackStore) return { ok: false, evictedIds: [], error: new Error(fallbackErrorMessage) };
  return onUnhandled(fallbackStore);
}

function toRpcChatImageWriteResult(
  response: SubtitleCacheHandledResponse<"put-chat-image">,
  fallbackErrorMessage: string
): ChatImageWriteResult {
  if (response.ok) {
    return {
      ok: true,
      evictedIds: response.evictedIds ?? [],
      ...(response.estimatedBytes !== undefined ? { estimatedBytes: response.estimatedBytes } : {})
    };
  }
  return { ok: false, evictedIds: [], error: new Error(response.error || fallbackErrorMessage) };
}

function toRpcWriteResult(
  response: SubtitleCacheHandledResponse<TrackWriteOp>,
  fallbackErrorMessage: string
): SubtitleStoreWriteResult {
  if (response.ok) {
    return {
      ok: true,
      evictedIds: response.evictedIds ?? [],
      ...(response.estimatedBytes !== undefined ? { estimatedBytes: response.estimatedBytes } : {})
    };
  }
  return { ok: false, evictedIds: [], error: new Error(response.error || fallbackErrorMessage) };
}

function toRpcAiWriteResult(
  response: SubtitleCacheHandledResponse<"put-ai-artifact">,
  fallbackErrorMessage: string
): AiArtifactWriteResult {
  if (response.ok) {
    return {
      ok: true,
      evictedKeys: response.evictedKeys ?? [],
      ...(response.estimatedBytes !== undefined ? { estimatedBytes: response.estimatedBytes } : {})
    };
  }
  return { ok: false, evictedKeys: [], error: new Error(response.error || fallbackErrorMessage) };
}

function fromWireChatImage(wire: WireChatImageRecord | null | undefined): ChatImageRecord | null {
  if (!wire) return null;
  const parts =
    typeof wire.dataUrl === "string" && wire.dataUrl
      ? chatImageDataUrlToParts(wire.dataUrl, wire.mime)
      : { mime: wire.mime, data: typeof wire.data === "string" ? wire.data : "" };
  if (!parts.data) return null;
  const mime = parts.mime || wire.mime;
  const blob = base64ToChatImageBlob(parts.data, mime);
  return {
    id: wire.id,
    conversationId: wire.conversationId,
    bvid: wire.bvid,
    mime,
    ...(wire.name !== undefined ? { name: wire.name } : {}),
    ...(wire.kind !== undefined ? { kind: wire.kind } : {}),
    data: parts.data,
    blob,
    byteLength: wire.byteLength || blob.size,
    estimatedBytes: wire.estimatedBytes || blob.size,
    createdAt: wire.createdAt,
    updatedAt: wire.updatedAt
  };
}

export async function toWirePutChatImageInput(input: PutChatImageInput): Promise<PutChatImageInput> {
  if (typeof Blob !== "undefined" && input.blob instanceof Blob) {
    const b64 = await chatImageBlobToBase64(input.blob);
    const mime = input.mime || input.blob.type || "application/octet-stream";
    return {
      id: input.id,
      conversationId: input.conversationId,
      ...(input.bvid !== undefined ? { bvid: input.bvid } : {}),
      ...(input.cid !== undefined ? { cid: input.cid } : {}),
      ...(input.site !== undefined ? { site: input.site } : {}),
      mime,
      ...(input.name !== undefined ? { name: input.name } : {}),
      ...(input.kind !== undefined ? { kind: input.kind } : {}),
      dataUrl: chatImageToDataUrl(mime, b64),
      ...(input.createdAt !== undefined ? { createdAt: input.createdAt } : {}),
      ...(input.updatedAt !== undefined ? { updatedAt: input.updatedAt } : {})
    };
  }
  if (typeof input.dataUrl === "string" && input.dataUrl) {
    const { blob: _blob, ...rest } = input;
    return rest;
  }
  if (typeof input.data === "string" && input.data) {
    return {
      id: input.id,
      conversationId: input.conversationId,
      ...(input.bvid !== undefined ? { bvid: input.bvid } : {}),
      ...(input.cid !== undefined ? { cid: input.cid } : {}),
      ...(input.site !== undefined ? { site: input.site } : {}),
      mime: input.mime,
      ...(input.name !== undefined ? { name: input.name } : {}),
      ...(input.kind !== undefined ? { kind: input.kind } : {}),
      dataUrl: input.data.startsWith("data:") ? input.data : chatImageToDataUrl(input.mime, input.data),
      ...(input.createdAt !== undefined ? { createdAt: input.createdAt } : {}),
      ...(input.updatedAt !== undefined ? { updatedAt: input.updatedAt } : {})
    };
  }
  return input;
}

function toWireLiveTextToolRecord(record: LiveTextToolRecord): Record<string, unknown> {
  const base: Record<string, unknown> = {
    callId: record.callId,
    source: record.source,
    status: record.status,
    objective: record.objective,
    summary: record.summary,
    markdown: record.markdown,
    startedAt: record.startedAt,
    ...(record.video ? { video: { ...record.video } } : {})
  };
  switch (record.status) {
    case "completed":
      base.endedAt = record.endedAt;
      if (record.durationMs !== undefined) base.durationMs = record.durationMs;
      return base;
    case "failed":
      base.endedAt = record.endedAt;
      if (record.durationMs !== undefined) base.durationMs = record.durationMs;
      base.error = record.error;
      return base;
    case "running":
      return base;
    default: {
      const _exhaustive: never = record;
      return _exhaustive;
    }
  }
}

function createSubtitleCacheRpcAdapter(): SubtitleIdbStore {
  return {
    viaBackground: true,
    getPageRecord: (bvid, cid) =>
      callSubtitleStoreRpcOrFallback(
        { type: "subtitle-cache", op: "get-page", bvid, cid },
        (response) => response.page ?? null,
        (fallbackStore) => fallbackStore.getPageRecord(bvid, cid),
        "读取字幕页缓存失败"
      ),
    rememberTrack: (bvid, cid, trackId) =>
      callSubtitleStoreRpcOrFallback(
        { type: "subtitle-cache", op: "remember-track", bvid, cid, trackId },
        () => undefined,
        (fallbackStore) => fallbackStore.rememberTrack(bvid, cid, trackId),
        "保存字幕轨偏好失败"
      ),
    listPageHeaders: () =>
      callSubtitleStoreRpcOrFallback(
        { type: "subtitle-cache", op: "list-page-headers" },
        (response) => (Array.isArray(response.headers) ? response.headers : []),
        (fallbackStore) => fallbackStore.listPageHeaders(),
        "读取字幕页头列表失败"
      ),
    listPageRecords: () =>
      callSubtitleStoreRpcOrFallback(
        { type: "subtitle-cache", op: "list-pages" },
        (response) => (Array.isArray(response.pages) ? response.pages : []),
        (fallbackStore) => fallbackStore.listPageRecords(),
        "读取已缓存视频列表失败"
      ),
    updatePageMeta: (input) =>
      callSubtitleStoreRpcOrFallback(
        {
          type: "subtitle-cache",
          op: "update-page-meta",
          bvid: input.bvid,
          cid: input.cid,
          ...(input.site ? { site: input.site } : {}),
          ...(input.title ? { title: input.title } : {}),
          ...(input.coverUrl ? { coverUrl: input.coverUrl } : {})
        },
        (response) => Boolean(response.updated),
        (fallbackStore) => fallbackStore.updatePageMeta(input),
        "保存视频标题与封面失败"
      ),
    getRawTrack: (bvid, cid, trackKey) =>
      callSubtitleStoreRpcOrFallback(
        { type: "subtitle-cache", op: "get-raw", bvid, cid, trackKey },
        (response) => response.items ?? null,
        (fallbackStore) => fallbackStore.getRawTrack(bvid, cid, trackKey),
        "读取原生字幕缓存失败"
      ),
    putRawTrack: (input) =>
      callSubtitleStoreWriteOrFallback(
        {
          type: "subtitle-cache",
          op: "put-raw",
          bvid: input.bvid,
          cid: input.cid,
          trackKey: input.trackKey,
          ...(input.lang ? { lang: input.lang } : {}),
          ...(input.kind ? { kind: input.kind } : {}),
          ...(input.edited ? { edited: true } : {}),
          items: input.items
        },
        (fallbackStore) => fallbackStore.putRawTrack(input),
        "写入原生字幕缓存失败"
      ),
    getSegmentedTrack: (bvid, cid, trackKey, segmentationSig) =>
      callSubtitleStoreRpcOrFallback(
        { type: "subtitle-cache", op: "get-segmented", bvid, cid, trackKey, segmentationSig },
        (response) => response.items ?? null,
        (fallbackStore) => fallbackStore.getSegmentedTrack(bvid, cid, trackKey, segmentationSig),
        "读取重断句缓存失败"
      ),
    putSegmentedTrack: (input) =>
      callSubtitleStoreWriteOrFallback(
        {
          type: "subtitle-cache",
          op: "put-segmented",
          bvid: input.bvid,
          cid: input.cid,
          trackKey: input.trackKey,
          segmentationSig: input.segmentationSig,
          items: input.items
        },
        (fallbackStore) => fallbackStore.putSegmentedTrack(input),
        "写入重断句缓存失败"
      ),
    getTranslatedTrack: (bvid, cid, sourceTrackKey, targetLang, translationSig) =>
      callSubtitleStoreRpcOrFallback(
        {
          type: "subtitle-cache",
          op: "get-translated",
          bvid,
          cid,
          sourceTrackKey,
          targetLang,
          ...(translationSig ? { translationSig } : {})
        },
        (response) => response.items ?? null,
        (fallbackStore) => fallbackStore.getTranslatedTrack(bvid, cid, sourceTrackKey, targetLang, translationSig),
        "读取译文缓存失败"
      ),
    upsertTranslatedTrack: (input) =>
      callSubtitleStoreWriteOrFallback(
        {
          type: "subtitle-cache",
          op: "upsert-translated",
          bvid: input.bvid,
          cid: input.cid,
          sourceTrackKey: input.sourceTrackKey,
          targetLang: input.targetLang,
          translationSig: input.translationSig,
          ...(input.mode ? { mode: input.mode } : {}),
          items: input.items,
          ...(input.replaceRange ? { replaceRange: input.replaceRange } : {})
        },
        (fallbackStore) => fallbackStore.upsertTranslatedTrack(input),
        "写入译文缓存失败"
      ),
    deleteTrackEntry: (input) =>
      callSubtitleStoreRpcOrFallback(
        { type: "subtitle-cache", op: "delete-entry", bvid: input.bvid, cid: input.cid, tier: input.tier, key: input.key },
        (response) => Boolean(response.ok),
        (fallbackStore) => fallbackStore.deleteTrackEntry(input),
        "删除字幕缓存条目失败"
      ),
    pruneAsrVariants: (args) =>
      callSubtitleStoreRpcOrFallback(
        {
          type: "subtitle-cache",
          op: "prune-asr",
          bvid: args.bvid,
          cid: args.cid,
          ...(args.keepTrackKey !== undefined ? { keepTrackKey: args.keepTrackKey } : {})
        },
        (response) => response.removedKeys ?? [],
        (fallbackStore) => fallbackStore.pruneAsrVariants(args),
        "清理过期 ASR 字幕缓存失败"
      ),
    clearTranslatedTracksForPage: (args) =>
      callSubtitleStoreRpcOrFallback(
        {
          type: "subtitle-cache",
          op: "clear-translated",
          bvid: args.bvid,
          cid: args.cid,
          ...(args.sourceTrackKey ? { sourceTrackKey: args.sourceTrackKey } : {}),
          ...(args.targetLang ? { targetLang: args.targetLang } : {})
        },
        (response) => response.removedKeys ?? [],
        (fallbackStore) => fallbackStore.clearTranslatedTracksForPage(args),
        "清理译文缓存失败"
      ),

    getAiArtifact: <TPayload = unknown>(key: string) =>
      callSubtitleStoreRpcOrFallback(
        { type: "subtitle-cache", op: "get-ai-artifact", key },
        (response) => (response.artifact ?? null) as AiArtifactRecord<TPayload> | null,
        (fallbackStore) => fallbackStore.getAiArtifact<TPayload>(key),
        "读取 AI 产物缓存失败"
      ),
    readAiArtifactPayloadRaw: async <TPayload = unknown>(key: string) =>
      (await requireFallbackSubtitleStore()).readAiArtifactPayloadRaw<TPayload>(key),
    getAiArtifactsMany: <TPayload = unknown>(keys: string[]) =>
      callSubtitleStoreRpcOrFallback(
        { type: "subtitle-cache", op: "get-ai-artifacts", keys },
        (response) => (response.artifacts ?? keys.map(() => null)) as Array<AiArtifactRecord<TPayload> | null>,
        (fallbackStore) => fallbackStore.getAiArtifactsMany<TPayload>(keys),
        "批量读取 AI 产物缓存失败"
      ),
    async putAiArtifact(input) {
      const outcome = await sendSubtitleStoreRpcDetailed({
        type: "subtitle-cache",
        op: "put-ai-artifact",
        key: input.key,
        ...(input.family ? { family: input.family } : {}),
        ...(input.bvid !== undefined ? { bvid: input.bvid } : {}),
        ...(input.cid !== undefined ? { cid: input.cid } : {}),
        payload: input.payload,
        ...(input.createdAt !== undefined ? { createdAt: input.createdAt } : {}),
        ...(input.updatedAt !== undefined ? { updatedAt: input.updatedAt } : {}),
        ...(input.lastUsedAt !== undefined ? { lastUsedAt: input.lastUsedAt } : {})
      });
      if (outcome.status === "handled") return toRpcAiWriteResult(outcome.response, "写入 AI 产物缓存失败");
      if (outcome.status === "error") return { ok: false, evictedKeys: [], error: outcome.error };
      const fallbackStore = await resolveFallbackSubtitleStore();
      if (!fallbackStore) return { ok: false, evictedKeys: [], error: new Error("写入 AI 产物缓存失败") };
      return fallbackStore.putAiArtifact(input);
    },
    deleteAiArtifact: (key) =>
      callSubtitleStoreRpcOrFallback(
        { type: "subtitle-cache", op: "delete-ai-artifact", key },
        (response) => Boolean(response.deleted),
        (fallbackStore) => fallbackStore.deleteAiArtifact(key),
        "删除 AI 产物缓存失败"
      ),
    listAiArtifactsByFamilyBvid: (family, bvid, keyPrefix) =>
      callSubtitleStoreRpcOrFallback(
        { type: "subtitle-cache", op: "list-ai-artifacts", family, bvid, ...(keyPrefix ? { keyPrefix } : {}) },
        (response) => (response.artifacts ?? []).filter((item): item is AiArtifactRecord => item !== null),
        (fallbackStore) => fallbackStore.listAiArtifactsByFamilyBvid(family, bvid, keyPrefix),
        "列举 AI 产物缓存失败"
      ),
    listAiArtifactsByBvid: async (bvid) => (await requireFallbackSubtitleStore()).listAiArtifactsByBvid(bvid),
    listAllAiArtifacts: async () => (await requireFallbackSubtitleStore()).listAllAiArtifacts(),
    clearVideo: (bvid, cid) =>
      callSubtitleStoreRpcOrFallback(
        { type: "subtitle-cache", op: "clear-video", bvid, ...(cid ? { cid } : {}) },
        (response) => ({
          removedPageIds: response.removedPageIds ?? [],
          removedArtifactKeys: response.removedArtifactKeys ?? []
        }),
        (fallbackStore) => fallbackStore.clearVideo(bvid, cid),
        "清理视频缓存失败"
      ),

    getChatImage: (id) =>
      callSubtitleStoreRpcOrFallback(
        { type: "subtitle-cache", op: "get-chat-image", id },
        (response) => fromWireChatImage(response.chatImage),
        (fallbackStore) => fallbackStore.getChatImage(id),
        "读取对话图片缓存失败"
      ),
    getChatImagesMany: (ids) =>
      callSubtitleStoreRpcOrFallback(
        { type: "subtitle-cache", op: "get-chat-images", ids },
        (response) => (response.chatImages ?? ids.map(() => null)).map(fromWireChatImage),
        (fallbackStore) => fallbackStore.getChatImagesMany(ids),
        "批量读取对话图片缓存失败"
      ),
    async putChatImage(input) {
      const wireInput = await toWirePutChatImageInput(input);
      const outcome = await sendSubtitleStoreRpcDetailed({
        type: "subtitle-cache",
        op: "put-chat-image",
        chatImage: wireInput
      });
      if (outcome.status === "handled") return toRpcChatImageWriteResult(outcome.response, "写入对话图片缓存失败");
      if (outcome.status === "error") return { ok: false, evictedIds: [], error: outcome.error };
      const fallbackStore = await resolveFallbackSubtitleStore();
      if (!fallbackStore) return { ok: false, evictedIds: [], error: new Error("写入对话图片缓存失败") };
      return fallbackStore.putChatImage(input);
    },
    async deleteChatImages(ids) {
      const outcome = await sendSubtitleStoreRpcDetailed({ type: "subtitle-cache", op: "delete-chat-images", ids });
      if (outcome.status === "handled") return outcome.response.ok ? outcome.response.removedIds : [];
      if (outcome.status === "error") return [];
      const fallbackStore = await resolveFallbackSubtitleStore();
      return fallbackStore ? fallbackStore.deleteChatImages(ids) : [];
    },
    async deleteChatImagesByConversationIds(conversationIds) {
      const outcome = await sendSubtitleStoreRpcDetailed({
        type: "subtitle-cache",
        op: "delete-chat-images-by-conversations",
        conversationIds
      });
      if (outcome.status === "handled") return outcome.response.ok ? outcome.response.removedIds : [];
      if (outcome.status === "error") return [];
      const fallbackStore = await resolveFallbackSubtitleStore();
      return fallbackStore ? fallbackStore.deleteChatImagesByConversationIds(conversationIds) : [];
    },
    async pruneChatImages(input) {
      const outcome = await sendSubtitleStoreRpcDetailed({
        type: "subtitle-cache",
        op: "prune-chat-images",
        validConversationIds: [...input.validConversationIds],
        ...(input.keepImageIds ? { keepImageIds: [...input.keepImageIds] } : {})
      });
      if (outcome.status === "handled") return outcome.response.ok ? outcome.response.removedIds : [];
      if (outcome.status === "error") return [];
      const fallbackStore = await resolveFallbackSubtitleStore();
      return fallbackStore ? fallbackStore.pruneChatImages(input) : [];
    },
    async clearAllChatImages() {
      const outcome = await sendSubtitleStoreRpcDetailed({ type: "subtitle-cache", op: "clear-chat-images" });
      if (outcome.status === "handled") return outcome.response.ok ? outcome.response.removedIds : [];
      if (outcome.status === "error") return [];
      const fallbackStore = await resolveFallbackSubtitleStore();
      return fallbackStore ? fallbackStore.clearAllChatImages() : [];
    },
    listChatImagesByConversationId: async (conversationId) =>
      (await requireFallbackSubtitleStore()).listChatImagesByConversationId(conversationId),
    listAllChatImages: async () => (await requireFallbackSubtitleStore()).listAllChatImages(),
    getConversationBytes: () =>
      callSubtitleStoreRpcOrFallback(
        { type: "subtitle-cache", op: "get-conversation-bytes" },
        (response) => response.bytes,
        (store) => store.getConversationBytes(),
        "读取会话占用失败"
      ),
    clearVideoCache: () =>
      callSubtitleStoreRpcOrFallback(
        { type: "subtitle-cache", op: "clear-video-cache" },
        () => undefined,
        (store) => store.clearVideoCache(),
        "清空视频缓存失败"
      ),
    getChatAttachmentsUsage: () =>
      callSubtitleStoreRpcOrFallback(
        { type: "subtitle-cache", op: "get-chat-attachments-usage" },
        (response) =>
          response.usage ?? {
            totalBytes: 0,
            imageBytes: 0,
            textBytes: 0,
            totalCount: 0,
            imageCount: 0,
            textCount: 0
          },
        (fallbackStore) => fallbackStore.getChatAttachmentsUsage(),
        "读取对话附件占用失败"
      ),

    getVideoCacheUsage: () =>
      callSubtitleStoreRpcOrFallback(
        { type: "subtitle-cache", op: "get-video-cache-usage" },
        (response) =>
          response.usage ?? {
            totalBytes: 0,
            subtitleBytes: 0,
            artifactBytes: 0,
            subtitlePageCount: 0,
            artifactCount: 0,
            maxBytes: 0
          },
        (fallbackStore) => fallbackStore.getVideoCacheUsage(),
        "读取缓存占用失败"
      ),
    syncVideoCacheMaxBytes: (maxBytes) => getDirectSubtitleStoreIfAvailable()?.syncVideoCacheMaxBytes(maxBytes),
    setVideoCacheMaxBytes: (maxBytes) =>
      callSubtitleStoreRpcOrFallback(
        { type: "subtitle-cache", op: "set-video-cache-limit", maxBytes },
        (response) => ({
          evictedPageIds: response.evictedPageIds ?? [],
          evictedArtifactKeys: response.evictedKeys ?? [],
          usage: response.usage ?? {
            totalBytes: 0,
            subtitleBytes: 0,
            artifactBytes: 0,
            subtitlePageCount: 0,
            artifactCount: 0,
            maxBytes
          }
        }),
        (fallbackStore) => fallbackStore.setVideoCacheMaxBytes(maxBytes),
        "更新缓存上限失败"
      ),

    getGeneralSegmentAnchor: (segmentId) =>
      callSubtitleStoreRpcOrFallback(
        { type: "subtitle-cache", op: "get-general-segment-anchor", segmentId },
        (response) => response.summaryAnchor,
        (store) => store.getGeneralSegmentAnchor(segmentId),
        "读取通用对话分段摘要失败"
      ),
    readGeneralIndex: (keys) =>
      callSubtitleStoreRpcOrFallback(
        { type: "subtitle-cache", op: "read-general-index", keys },
        (response) => response.entries,
        (store) => store.readGeneralIndex(keys),
        "读取通用对话索引失败"
      ),
    readGeneralMessages: (query) =>
      callSubtitleStoreRpcOrFallback(
        { type: "subtitle-cache", op: "read-general-messages", query },
        (response) => response.rows,
        (store) => store.readGeneralMessages(query),
        "读取通用对话原文失败"
      ),
    repairGeneralIndex: (sequences) =>
      callSubtitleStoreRpcOrFallback(
        { type: "subtitle-cache", op: "repair-general-index", sequences },
        () => undefined,
        (store) => store.repairGeneralIndex(sequences),
        "修复通用对话索引失败"
      ),
    getConversation: (id) =>
      callSubtitleStoreRpcOrFallback(
        { type: "subtitle-cache", op: "get-conversation", id },
        (response) => response.conversation ?? null,
        (fallbackStore) => fallbackStore.getConversation(id),
        "读取历史对话失败"
      ),
    listConversationMetas: () =>
      callSubtitleStoreRpcOrFallback(
        { type: "subtitle-cache", op: "list-conversation-metas" },
        (response) => response.conversationMetas ?? [],
        (fallbackStore) => fallbackStore.listConversationMetas(),
        "读取历史对话头列表失败"
      ),
    searchConversationMessages: (ids, query) =>
      callSubtitleStoreRpcOrFallback(
        { type: "subtitle-cache", op: "search-conversation-messages", ids, query },
        (response) => response.hits,
        (fallbackStore) => fallbackStore.searchConversationMessages(ids, query),
        "搜索历史对话失败"
      ),
    listConversations: () =>
      callSubtitleStoreRpcOrFallback(
        { type: "subtitle-cache", op: "list-conversations" },
        (response) => response.conversations ?? [],
        (fallbackStore) => fallbackStore.listConversations(),
        "读取历史对话列表失败"
      ),
    countConversations: () =>
      callSubtitleStoreRpcOrFallback(
        { type: "subtitle-cache", op: "count-conversations" },
        (response) => Number(response.count) || 0,
        (fallbackStore) => fallbackStore.countConversations(),
        "统计历史对话数量失败"
      ),
    putConversation: (record) =>
      callSubtitleStoreRpcOrFallback(
        { type: "subtitle-cache", op: "put-conversation", conversation: record },
        () => undefined,
        (fallbackStore) => fallbackStore.putConversation(record),
        "保存历史对话失败"
      ),
    putConversationsMany: (records) =>
      callSubtitleStoreRpcOrFallback(
        { type: "subtitle-cache", op: "put-conversations", conversations: records },
        () => undefined,
        (fallbackStore) => fallbackStore.putConversationsMany(records),
        "批量保存历史对话失败"
      ),
    deleteConversations: (ids) =>
      callSubtitleStoreRpcOrFallback(
        { type: "subtitle-cache", op: "delete-conversations", ids },
        (response) => response.removedIds ?? [],
        (fallbackStore) => fallbackStore.deleteConversations(ids),
        "删除历史对话失败"
      ),
    clearAllConversations: () =>
      callSubtitleStoreRpcOrFallback(
        { type: "subtitle-cache", op: "clear-conversations" },
        (response) => response.removedIds ?? [],
        (fallbackStore) => fallbackStore.clearAllConversations(),
        "清空历史对话失败"
      ),
    pruneConversationsToLimit: (maxCount) =>
      callSubtitleStoreRpcOrFallback(
        { type: "subtitle-cache", op: "prune-conversations", maxCount },
        (response) => ({
          removedIds: response.removedIds ?? [],
          keptCount: Number(response.keptCount) || 0
        }),
        (fallbackStore) => fallbackStore.pruneConversationsToLimit(maxCount),
        "裁剪历史对话失败"
      ),
    async upsertConversationAtomic(input) {
      const wireImages = Array.isArray(input.images) && input.images.length > 0
        ? await Promise.all(input.images.map(toWirePutChatImageInput))
        : undefined;
      return callSubtitleStoreRpcOrFallback(
        {
          type: "subtitle-cache",
          op: "upsert-conversation-atomic",
          conversation: input.conversation,
          ...(input.appendTurn ? { appendTurn: input.appendTurn } : {}),
          ...(input.replaceSummaries !== undefined ? { replaceSummaries: input.replaceSummaries } : {}),
          ...(wireImages ? { chatImages: wireImages } : {}),
          ...(input.maxCount !== undefined ? { maxCount: input.maxCount } : {})
        },
        (response) => {
          if (!response.summary) throw new Error("保存历史对话失败");
          return { summary: response.summary, prunedIds: response.prunedIds ?? [] };
        },
        (fallbackStore) => fallbackStore.upsertConversationAtomic(input),
        "保存历史对话失败"
      );
    },
    upsertLiveTextToolItemAtomic: (input) =>
      callSubtitleStoreRpcOrFallback(
        {
          type: "subtitle-cache",
          op: "upsert-live-text-tool-item-atomic",
          liveTextToolRecord: toWireLiveTextToolRecord(input.record),
          ...(input.maxRecordsPerVideo !== undefined ? { maxRecordsPerVideo: input.maxRecordsPerVideo } : {})
        },
        (response) => ({ summary: response.summary ?? null }),
        (fallbackStore) => fallbackStore.upsertLiveTextToolItemAtomic(input),
        "保存伴看记录失败"
      ),
    getQuizProgress: (id) =>
      callSubtitleStoreRpcOrFallback(
        { type: "subtitle-cache", op: "get-quiz-progress", id },
        (response) => response.progress,
        (store) => store.getQuizProgress(id),
        "读取自测进度失败"
      ),
    patchQuizProgress: (id, patch) =>
      callSubtitleStoreRpcOrFallback(
        { type: "subtitle-cache", op: "patch-quiz-progress", id, patch },
        () => undefined,
        (store) => store.patchQuizProgress(id, patch),
        "保存自测进度失败"
      ),
    patchConversationSummaryAnchor: (input) =>
      callSubtitleStoreRpcOrFallback(
        {
          type: "subtitle-cache",
          op: "patch-conversation-summary-anchor",
          ...(input.segmentId ? { segmentId: input.segmentId } : {}),
          id: input.id,
          summaryAnchor: input.summaryAnchor,
          ...(input.expectedCoveredMessageIds
            ? { expectedCoveredMessageIds: [...input.expectedCoveredMessageIds] }
            : {}),
          ...(input.expectedBoundaryContent !== undefined
            ? { expectedBoundaryContent: input.expectedBoundaryContent }
            : {})
        },
        (response): PatchConversationSummaryAnchorResult =>
          response.updated
            ? {
                updated: true,
                summaryAnchor: response.summaryAnchor ?? input.summaryAnchor
              }
            : {
                updated: false,
                ...(response.summaryAnchor ? { summaryAnchor: response.summaryAnchor } : {})
              },
        (fallbackStore) => fallbackStore.patchConversationSummaryAnchor(input),
        "更新会话摘要锚点失败"
      ),
    deleteConversationAtomic: (ids, segmentId) =>
      callSubtitleStoreRpcOrFallback(
        { type: "subtitle-cache", op: "delete-conversation-atomic", ids, ...(segmentId !== undefined ? { segmentId } : {}) },
        (response) => ({
          removedIds: response.removedIds ?? [],
          removedImageIds: response.removedImageIds ?? []
        }),
        (fallbackStore) => fallbackStore.deleteConversationAtomic(ids, segmentId),
        "删除历史对话失败"
      ),
    clearConversationsAtomic: () =>
      callSubtitleStoreRpcOrFallback(
        { type: "subtitle-cache", op: "clear-conversations-atomic" },
        (response) => ({
          removedIds: response.removedIds ?? [],
          removedImageIds: response.removedImageIds ?? []
        }),
        (fallbackStore) => fallbackStore.clearConversationsAtomic(),
        "清空历史对话失败"
      ),
    async migrateLegacyConversationsAtomic(input) {
      const wireImages = Array.isArray(input.images) && input.images.length > 0
        ? await Promise.all(input.images.map(toWirePutChatImageInput))
        : undefined;
      return callSubtitleStoreRpcOrFallback(
        {
          type: "subtitle-cache",
          op: "migrate-legacy-conversations",
          conversations: [...input.conversations],
          ...(wireImages ? { chatImages: wireImages } : {})
        },
        (response) => ({
          migrated: Boolean(response.migrated),
          importedCount: Number(response.importedCount) || 0
        }),
        (fallbackStore) => fallbackStore.migrateLegacyConversationsAtomic(input),
        "迁移旧版历史对话失败"
      );
    },

    getNoteHighlights: (videoKey) =>
      callSubtitleStoreRpcOrFallback(
        { type: "subtitle-cache", op: "get-note-highlights", videoKey },
        (response) => response.noteHighlights ?? null,
        (fallbackStore) => fallbackStore.getNoteHighlights(videoKey),
        "读取划词高亮失败"
      ),
    putNoteHighlights: (record) =>
      callSubtitleStoreRpcOrFallback(
        { type: "subtitle-cache", op: "put-note-highlights", noteHighlights: record },
        () => undefined,
        (fallbackStore) => fallbackStore.putNoteHighlights(record),
        "保存划词高亮失败"
      ),
    putNoteHighlightsMany: (records, markMetaKey, markMetaValue) =>
      callSubtitleStoreRpcOrFallback(
        {
          type: "subtitle-cache",
          op: "put-note-highlights-many",
          noteHighlightsList: [...records],
          ...(markMetaKey !== undefined ? { markMetaKey } : {}),
          ...(markMetaValue !== undefined ? { markMetaValue } : {})
        },
        () => undefined,
        (fallbackStore) => fallbackStore.putNoteHighlightsMany(records, markMetaKey, markMetaValue),
        "批量保存划词高亮失败"
      ),
    deleteNoteHighlights: (videoKey) =>
      callSubtitleStoreRpcOrFallback(
        { type: "subtitle-cache", op: "delete-note-highlights", videoKey },
        (response) => Boolean(response.deleted),
        (fallbackStore) => fallbackStore.deleteNoteHighlights(videoKey),
        "删除划词高亮失败"
      ),
    listNoteHighlights: () =>
      callSubtitleStoreRpcOrFallback(
        { type: "subtitle-cache", op: "list-note-highlights" },
        (response) => response.noteHighlightsList ?? [],
        (fallbackStore) => fallbackStore.listNoteHighlights(),
        "列举划词高亮失败"
      ),

    getNoteDraft: (draftKey) =>
      callSubtitleStoreRpcOrFallback(
        { type: "subtitle-cache", op: "get-note-draft", draftKey },
        (response) => response.noteDraft ?? null,
        (fallbackStore) => fallbackStore.getNoteDraft(draftKey),
        "读取笔记草稿失败"
      ),
    putNoteDraft: (record) =>
      callSubtitleStoreRpcOrFallback(
        { type: "subtitle-cache", op: "put-note-draft", noteDraft: record },
        () => undefined,
        (fallbackStore) => fallbackStore.putNoteDraft(record),
        "保存笔记草稿失败"
      ),
    deleteNoteDraft: (draftKey) =>
      callSubtitleStoreRpcOrFallback(
        { type: "subtitle-cache", op: "delete-note-draft", draftKey },
        (response) => Boolean(response.deleted),
        (fallbackStore) => fallbackStore.deleteNoteDraft(draftKey),
        "删除笔记草稿失败"
      ),
    listNoteDrafts: () =>
      callSubtitleStoreRpcOrFallback(
        { type: "subtitle-cache", op: "list-note-drafts" },
        (response) => response.noteDraftsList ?? [],
        (fallbackStore) => fallbackStore.listNoteDrafts(),
        "列举笔记草稿失败"
      ),

    getStoreMeta: <T = unknown>(key: string) =>
      callSubtitleStoreRpcOrFallback(
        { type: "subtitle-cache", op: "get-store-meta", key },
        (response) => (response.metaValue ?? null) as T | null,
        (fallbackStore) => fallbackStore.getStoreMeta<T>(key),
        "读取元数据失败"
      ),
    putStoreMeta: (key, value) =>
      callSubtitleStoreRpcOrFallback(
        { type: "subtitle-cache", op: "put-store-meta", key, metaValue: value },
        () => undefined,
        (fallbackStore) => fallbackStore.putStoreMeta(key, value),
        "写入元数据失败"
      ),
    deleteStoreMeta: (key) =>
      callSubtitleStoreRpcOrFallback(
        { type: "subtitle-cache", op: "delete-store-meta", key },
        () => undefined,
        (fallbackStore) => fallbackStore.deleteStoreMeta(key),
        "删除元数据失败"
      ),

    clearAll: async () => (await requireFallbackSubtitleStore()).clearAll(),
    setWriteInterceptorForTests: (interceptor) =>
      setSubtitleCacheWriteInterceptorForTests(interceptor)
  };
}

const rpcSubtitleIdbStore = createSubtitleCacheRpcAdapter();

export function resolveActiveSubtitleStore(): SubtitleIdbStore {
  const override = getSubtitleStoreOverrideForTests();
  if (override) return override;
  if (shouldRouteViaBackground()) return rpcSubtitleIdbStore;
  const direct = getDirectSubtitleStoreIfAvailable();
  if (direct) return direct;
  if (typeof __BILISCRIPT_TARGET__ === "undefined" || isRpcClientPageContext()) {
    return rpcSubtitleIdbStore;
  }
  return resolveDirectSubtitleStore();
}

type LibraryRow<K extends SubtitleLibraryPort> =
  Awaited<ReturnType<SubtitleIdbStore[typeof SUBTITLE_LIBRARY_PORTS[K]]>>[number];

function readLibraryRows<K extends SubtitleLibraryPort>(name: K): Promise<LibraryRow<K>[]> {
  return new Promise((resolve, reject) => {
    const port = chrome.runtime.connect({ name });
    const rows: LibraryRow<K>[] = [];
    let pending = "";
    port.onDisconnect.addListener(() => reject(new Error(chrome.runtime.lastError?.message || "视频库读取连接已断开")));
    port.onMessage.addListener((chunk) => {
      try {
        if (chunk === null) {
          if (pending) throw new Error("视频库记录不完整");
          resolve(rows);
          port.disconnect();
          return;
        }
        if (typeof chunk !== "string") throw new Error("视频库数据格式错误");
        const lines = (pending + chunk).split("\n");
        pending = lines.pop() ?? "";
        for (const line of lines) rows.push(JSON.parse(line));
        port.postMessage(null);
      } catch (error) {
        reject(error);
        port.disconnect();
      }
    });
  });
}

export function resolveOffscreenLibraryStore() {
  const store = resolveActiveSubtitleStore();
  if (!store.viaBackground) return store;
  return {
    getPageRecord: store.getPageRecord,
    listPageRecords: () => readLibraryRows("subtitle-library-pages"),
    listAllAiArtifacts: () => readLibraryRows("subtitle-library-artifacts"),
    listConversationMetas: () => readLibraryRows("subtitle-library-conversations"),
    listNoteHighlights: () => readLibraryRows("subtitle-library-highlights")
  };
}

export type VideoCacheClearHook = (bvid?: string, cid?: string) => void;

const videoCacheClearHooks = new Set<VideoCacheClearHook>();

export function registerVideoCacheClearHook(hook: VideoCacheClearHook): () => void {
  videoCacheClearHooks.add(hook);
  return () => {
    videoCacheClearHooks.delete(hook);
  };
}

export function runVideoCacheClearHooks(bvid?: string, cid?: string): void {
  for (const hook of videoCacheClearHooks) {
    try {
      hook(bvid, cid);
    } catch {
    }
  }
}
