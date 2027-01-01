import { normalizeConversations } from "@biliscript/core/ai/conversation";
import { GENERAL_MAIN_STREAM_ID, isGeneralMainStreamId } from "@biliscript/core/ai/conversation-types";
import { extractSegmentMessages, mergeLegacyGeneralConversations } from "@biliscript/core/ai/general-stream";
import { CONVERSATIONS_SYNC_SIGNAL_KEY } from "../shared/messaging-protocol.js";
import { isPlaylistPage } from "@biliscript/core/bilibili/video-id-shared";
import { resolveBiliHistoryUrl } from "./history-video.js";
import type { ImagePart } from "@biliscript/core/ai/types";
import { normalizeChatHistoryMaxCount } from "@biliscript/core/settings/validators";
import { isLiveTextToolHistoryEntry } from "@biliscript/core/settings/live-text-tool-history";
import type { LiveTextToolRecord } from "../live/live-text-tool-records.js";
import { logWarn } from "@biliscript/core/shared/logging";
import { contentEventBus } from "../shared/content-event-bus.js";
import { parseConversationId, type ConversationId } from "@biliscript/core/shared/brand";
import {
  extractYoutubeVideoId,
  normalizeSiteId,
  resolveVideoStorageKey,
  type SiteId
} from "@biliscript/reader/shared/site";
import {
  createYoutubeVideoRef,
  fromLegacyVideoStoragePair,
  toVideoStorageBvid,
  type VideoRef
} from "@biliscript/core/shared/video-ref";
import { fnv1a32 } from "@biliscript/core/shared/text-primitives";
import {
  computeChatTextAttachmentId,
  decodeTextAttachmentFromBase64,
  encodeTextAttachmentBytes,
  isPersistedTextAttachmentRef,
  isTextAttachmentPart,
  normalizeTextAttachmentMime,
  sanitizeTextAttachmentName,
  type PersistedTextAttachmentEntry,
  type TextAttachmentPart
} from "@biliscript/core/shared/text-attachments";
import type {
  ChatImageRecord,
  PatchConversationSummaryAnchorInput,
  PatchConversationSummaryAnchorResult,
  PersistedConversationRecord,
  PruneConversationsResult,
  PutChatImageInput,
  SubtitleIdbStore
} from "../subtitle/idb-store.js";
import { resolveActiveSubtitleStore, shouldRouteViaBackground } from "../subtitle/store-client.js";
import {
  applyLiveContextToMain,
  chatSessionState,
  detachConversationIdentity,
  setSavedConversations
} from "@biliscript/reader/chat/chat-state";
import {
  toConversationSummaryItem,
  type ChatSessionMessage,
  type ChatSessionUserMessage,
  type ConversationSummaryItem,
  type OrdinaryConversation
} from "@biliscript/reader/chat/conversation-types";
import type { StorageArea } from "@biliscript/core/shared/storage-area";

export type StoredConversation = ReturnType<typeof normalizeConversations>[number];
export const HISTORY_STORAGE_KEY = "biliscript_ai_conversations_v1";
export { CONVERSATIONS_SYNC_SIGNAL_KEY };

interface ConversationSyncSignalBase {
  originClientId: string;
  seq: number;
}

export interface UpsertConversationSyncSignal extends ConversationSyncSignalBase {
  op: "upsert";
  summary: ConversationSummaryItem;
  prunedIds?: ConversationId[];
}

export interface DeleteConversationSyncSignal extends ConversationSyncSignalBase {
  op: "delete";
  deletedIds: ConversationId[];
}

export interface ClearConversationSyncSignal extends ConversationSyncSignalBase {
  op: "clear";
}

export type ConversationSyncSignal =
  | UpsertConversationSyncSignal
  | DeleteConversationSyncSignal
  | ClearConversationSyncSignal;

type ConversationSyncSignalInput =
  | Omit<UpsertConversationSyncSignal, "seq">
  | Omit<DeleteConversationSyncSignal, "seq">
  | Omit<ClearConversationSyncSignal, "seq">;

export interface PersistedImageRef {
  mime: string;
  idbRef: string;
}

export type PersistedImageEntry = ImagePart | PersistedImageRef;

export function createTabClientId(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  return `tab_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
}

const TAB_CLIENT_ID = createTabClientId();
let syncSignalSeq = 0;

export function getTabClientId(): string {
  return TAB_CLIENT_ID;
}

function resolveDefaultLocalStorage(storage?: StorageArea): StorageArea | undefined {
  if (storage) {
    return storage;
  }
  return typeof chrome !== "undefined" ? chrome.storage?.local : undefined;
}

export async function resolveChatHistoryMaxCount(syncStorage?: StorageArea): Promise<number> {
  const sync =
    syncStorage ||
    (typeof chrome !== "undefined" ? chrome.storage?.sync : undefined);
  if (!sync?.get) {
    return 0;
  }
  try {
    const res = await sync.get(["chatHistoryMaxCount"]);
    return normalizeChatHistoryMaxCount(res?.chatHistoryMaxCount);
  } catch {
    return 0;
  }
}

export function isPersistedImageRef(value: unknown): value is PersistedImageRef {
  if (!value || typeof value !== "object") {
    return false;
  }
  return (
    "mime" in value &&
    typeof value.mime === "string" &&
    Boolean(value.mime.trim()) &&
    "idbRef" in value &&
    typeof value.idbRef === "string" &&
    Boolean(value.idbRef.trim())
  );
}

export function isInlineImagePart(value: unknown): value is ImagePart {
  if (!value || typeof value !== "object") {
    return false;
  }
  return (
    "mime" in value &&
    typeof value.mime === "string" &&
    Boolean(value.mime.trim()) &&
    "data" in value &&
    typeof value.data === "string" &&
    Boolean(value.data)
  );
}

export function computeChatImageId(conversationId: string, mime: string, data: string): string {
  const cleanConvId = String(conversationId || "").trim();
  const cleanMime = String(mime || "").trim();
  const h1 = fnv1a32(`${cleanMime}\u0000${data}`).toString(36);
  const h2 = fnv1a32(
    `${data.length}\u0000${data.slice(0, 64)}\u0000${data.slice(-64)}\u0000${cleanMime}`
  ).toString(36);
  return `img_${cleanConvId}_${h1}_${h2}_${data.length.toString(36)}`;
}

function extractConversationStorageBvid(item: unknown): string {
  if (!item || typeof item !== "object") {
    return "";
  }
  const obj = item as {
    site?: unknown;
    bvid?: unknown;
    cid?: unknown;
    url?: unknown;
    contextUrl?: unknown;
    contextRef?: { site?: unknown; bvid?: unknown; cid?: unknown; url?: unknown } | null;
    contextSnapshot?: { site?: unknown; bvid?: unknown; cid?: unknown; url?: unknown } | null;
  };
  const url = String(
    obj.contextRef?.url || obj.contextSnapshot?.url || obj.contextUrl || obj.url || ""
  ).trim();
  const rawBvid = String(
    obj.contextRef?.bvid || obj.contextSnapshot?.bvid || obj.bvid || ""
  ).trim();
  const rawCid = String(
    obj.contextRef?.cid || obj.contextSnapshot?.cid || obj.cid || ""
  ).trim();
  const rawExplicitSite =
    obj.contextRef?.site ||
    obj.contextSnapshot?.site ||
    obj.site;
  const explicitSite: SiteId | undefined =
    typeof rawExplicitSite === "string" && rawExplicitSite.trim()
      ? normalizeSiteId(rawExplicitSite)
      : undefined;
  let ref: VideoRef | null = fromLegacyVideoStoragePair({
    bvid: rawBvid,
    cid: rawCid,
    ...(explicitSite !== undefined ? { site: explicitSite } : {})
  });
  if (!ref && explicitSite !== "bilibili" && url) {
    const ytId = extractYoutubeVideoId(url);
    if (ytId) {
      ref = createYoutubeVideoRef(ytId);
    }
  }
  if (ref) {
    switch (ref.site) {
      case "bilibili":
      case "youtube":
        return toVideoStorageBvid(ref);
      default: {
        const _exhaustive: never = ref;
        return _exhaustive;
      }
    }
  }
  if (!rawBvid) {
    return "";
  }
  if (explicitSite === "youtube") {
    return resolveVideoStorageKey("youtube", rawBvid, rawCid).bvid;
  }
  return rawBvid;
}

interface HydrationScanResult {
  hydratedRaw: unknown[];
  hasLegacyInlineImages: boolean;
  readRpcFailed: boolean;
}

async function hydrateRawConversations(
  rawValue: unknown,
  store: SubtitleIdbStore
): Promise<HydrationScanResult> {
  let hasLegacyInlineImages = false;
  let readRpcFailed = false;

  if (!Array.isArray(rawValue)) {
    return {
      hydratedRaw: [],
      hasLegacyInlineImages,
      readRpcFailed
    };
  }

  const refsToFetch: string[] = [];
  const seenRefs = new Set<string>();

  for (const item of rawValue) {
    if (!item || typeof item !== "object" || isLiveTextToolHistoryEntry(item)) {
      continue;
    }
    const messages = "messages" in item ? item.messages : undefined;
    if (!Array.isArray(messages)) {
      continue;
    }
    for (const msg of messages) {
      if (!msg || typeof msg !== "object") {
        continue;
      }
      for (const [list, isRef, isInline] of [
        ["images" in msg ? msg.images : undefined, isPersistedImageRef, isInlineImagePart],
        ["attachments" in msg ? msg.attachments : undefined, isPersistedTextAttachmentRef, isTextAttachmentPart]
      ] as const) {
        if (!Array.isArray(list)) continue;
        for (const entry of list) {
          if (isRef(entry)) {
            const refId = entry.idbRef.trim();
            if (!seenRefs.has(refId)) {
              seenRefs.add(refId);
              refsToFetch.push(refId);
            }
          } else if (isInline(entry)) {
            hasLegacyInlineImages = true;
          }
        }
      }
    }
  }

  const resolvedById = new Map<string, ChatImageRecord>();
  const missingRefs: string[] = [];

  if (refsToFetch.length > 0) {
    try {
      const records = await store.getChatImagesMany(refsToFetch);
      for (let i = 0; i < refsToFetch.length; i += 1) {
        const refId = refsToFetch[i];
        if (refId === undefined) {
          continue;
        }
        const rec = Array.isArray(records) ? records[i] : null;
        if (
          rec &&
          typeof rec.mime === "string" &&
          Boolean(rec.mime.trim()) &&
          typeof rec.data === "string" &&
          Boolean(rec.data)
        ) {
          resolvedById.set(refId, rec);
        } else {
          missingRefs.push(refId);
        }
      }
      if (missingRefs.length > 0) {
        logWarn(
          "[BILISCRIPT] chat image records missing or corrupted in IndexedDB; degrading affected images only",
          { missingCount: missingRefs.length, missingIds: missingRefs.slice(0, 5) }
        );
      }
    } catch (error) {
      readRpcFailed = true;
      logWarn(
        "[BILISCRIPT] failed to hydrate chat images from IndexedDB; continuing without externalized images",
        {
          count: refsToFetch.length,
          error: error instanceof Error ? error.message : String(error)
        }
      );
    }
  }

  if (refsToFetch.length === 0) {
    return {
      hydratedRaw: rawValue,
      hasLegacyInlineImages,
      readRpcFailed
    };
  }

  const hydratedRaw = rawValue.map((item) => {
    if (!item || typeof item !== "object" || isLiveTextToolHistoryEntry(item)) {
      return item;
    }
    const rawMessages = "messages" in item ? item.messages : undefined;
    if (!Array.isArray(rawMessages)) {
      return item;
    }
    let convChanged = false;
    const nextMessages = rawMessages.map((msg) => {
      if (!msg || typeof msg !== "object") {
        return msg;
      }
      const rawImages = "images" in msg ? msg.images : undefined;
      const rawAttachments = "attachments" in msg ? msg.attachments : undefined;
      if (!Array.isArray(rawImages) && !Array.isArray(rawAttachments)) {
        return msg;
      }
      let msgChanged = false;
      const nextMsg: Record<string, unknown> = { ...msg };

      if (Array.isArray(rawImages)) {
        let msgHasImageRef = false;
        const hydratedImages: ImagePart[] = [];
        for (const entry of rawImages) {
          if (isPersistedImageRef(entry)) {
            msgHasImageRef = true;
            const refId = entry.idbRef.trim();
            const hit = resolvedById.get(refId);
            if (hit) {
              const mime = hit.mime.trim() || entry.mime.trim();
              hydratedImages.push({ mime, data: hit.data });
            } else if (isInlineImagePart(entry)) {
              hydratedImages.push({ mime: entry.mime, data: entry.data });
            }
          } else if (isInlineImagePart(entry)) {
            hydratedImages.push({ mime: entry.mime, data: entry.data });
          }
        }
        if (msgHasImageRef) {
          msgChanged = true;
          if (hydratedImages.length > 0) {
            nextMsg.images = hydratedImages;
          } else {
            delete nextMsg.images;
          }
        }
      }

      if (Array.isArray(rawAttachments)) {
        let msgHasAttachmentRef = false;
        const hydratedAttachments: TextAttachmentPart[] = [];
        for (const entry of rawAttachments) {
          if (isPersistedTextAttachmentRef(entry)) {
            msgHasAttachmentRef = true;
            const refId = entry.idbRef.trim();
            const hit = resolvedById.get(refId);
            const content = hit ? decodeTextAttachmentFromBase64(hit.data) : null;
            if (hit && content !== null) {
              const name = sanitizeTextAttachmentName(hit.name || entry.name);
              const mime = normalizeTextAttachmentMime(name, hit.mime || entry.mime);
              const byteLength = hit.byteLength > 0 ? hit.byteLength : entry.byteLength;
              hydratedAttachments.push({ name, mime, content, byteLength });
            } else if (isTextAttachmentPart(entry)) {
              hydratedAttachments.push(entry);
            }
          } else if (isTextAttachmentPart(entry)) {
            hydratedAttachments.push(entry);
          }
        }
        if (msgHasAttachmentRef) {
          msgChanged = true;
          if (hydratedAttachments.length > 0) {
            nextMsg.attachments = hydratedAttachments;
          } else {
            delete nextMsg.attachments;
          }
        }
      }

      if (!msgChanged) {
        return msg;
      }
      convChanged = true;
      return nextMsg;
    });
    return convChanged ? { ...item, messages: nextMessages } : item;
  });

  return {
    hydratedRaw,
    hasLegacyInlineImages,
    readRpcFailed
  };
}

type PersistedChatSessionMessage =
  | (Omit<ChatSessionUserMessage, "images" | "attachments"> & {
      images?: PersistedImageEntry[];
      attachments?: PersistedTextAttachmentEntry[];
    })
  | Exclude<ChatSessionMessage, ChatSessionUserMessage>;

function toPersistedOrdinaryConversation(
  conv: OrdinaryConversation,
  messages: readonly PersistedChatSessionMessage[]
): PersistedConversationRecord {
  const directUrl = conv.isVideoContext && conv.contextRef?.site !== "youtube" &&
    (isPlaylistPage(conv.contextUrl) || isPlaylistPage(conv.contextRef?.url || ""))
    ? resolveBiliHistoryUrl(conv)
    : "";
  return {
    id: conv.id,
    kind: conv.kind,
    title: conv.title,
    contextKey: conv.contextKey,
    contextTitle: conv.contextTitle,
    contextUrl: directUrl || conv.contextUrl,
    isVideoContext: conv.isVideoContext,
    createdAt: conv.createdAt,
    updatedAt: conv.updatedAt,
    contextRef: directUrl && conv.contextRef ? { ...conv.contextRef, url: directUrl } : conv.contextRef,
    messages: [...messages],
    ...(conv.transcriptMode ? { transcriptMode: conv.transcriptMode } : {}),
    ...(conv.summaryAnchor ? { summaryAnchor: conv.summaryAnchor } : {}),
    ...(conv.danmakuDigest ? { danmakuDigest: conv.danmakuDigest } : {})
  };
}

export function extractImagesForAtomicWrite(
  conversations: readonly StoredConversation[]
): {
  persisted: PersistedConversationRecord[];
  images: PutChatImageInput[];
} {
  const images: PutChatImageInput[] = [];
  const seenImageIds = new Set<string>();
  const now = Date.now();
  const persisted: PersistedConversationRecord[] = [];

  for (const conv of conversations) {
    if (isLiveTextToolHistoryEntry(conv)) {
      persisted.push(conv);
      continue;
    }
    const bvid = extractConversationStorageBvid(conv);
    const nextMessages: PersistedChatSessionMessage[] = [];

    for (const msg of conv.messages) {
      if (msg.role !== "user") {
        nextMessages.push(msg);
        continue;
      }
      const hasImages = Array.isArray(msg.images) && msg.images.length > 0;
      const hasAttachments = Array.isArray(msg.attachments) && msg.attachments.length > 0;
      if (!hasImages && !hasAttachments) {
        nextMessages.push(msg);
        continue;
      }

      const nextImages: PersistedImageEntry[] = [];
      if (hasImages && msg.images) {
        for (const img of msg.images) {
          if (!isInlineImagePart(img)) {
            continue;
          }
          const mime = img.mime.trim();
          const idbRef = computeChatImageId(conv.id, mime, img.data);
          nextImages.push({ mime, idbRef });
          if (!seenImageIds.has(idbRef)) {
            seenImageIds.add(idbRef);
            images.push({
              id: idbRef,
              conversationId: conv.id,
              bvid,
              mime,
              kind: "image",
              data: img.data,
              createdAt: conv.createdAt,
              updatedAt: conv.updatedAt,
              lastUsedAt: now
            });
          }
        }
      }

      const nextAttachments: PersistedTextAttachmentEntry[] = [];
      if (hasAttachments && msg.attachments) {
        for (const att of msg.attachments) {
          if (!isTextAttachmentPart(att)) {
            continue;
          }
          const name = sanitizeTextAttachmentName(att.name);
          const mime = normalizeTextAttachmentMime(name, att.mime);
          const encoded = encodeTextAttachmentBytes({ name, mime, content: att.content });
          const blob = new Blob([encoded.bytes], { type: encoded.type });
          if (blob.size === 0) {
            continue;
          }
          const idbRef = computeChatTextAttachmentId(conv.id, name, mime, att.content);
          nextAttachments.push({ name, mime, byteLength: blob.size, idbRef });
          if (!seenImageIds.has(idbRef)) {
            seenImageIds.add(idbRef);
            images.push({
              id: idbRef,
              conversationId: conv.id,
              bvid,
              mime,
              name,
              kind: "text",
              blob,
              createdAt: conv.createdAt,
              updatedAt: conv.updatedAt,
              lastUsedAt: now
            });
          }
        }
      }

      const { images: _droppedImages, attachments: _droppedAttachments, ...baseUserMsg } = msg;
      nextMessages.push({
        ...baseUserMsg,
        ...(nextImages.length > 0 ? { images: nextImages } : {}),
        ...(nextAttachments.length > 0 ? { attachments: nextAttachments } : {})
      });
    }

    persisted.push(toPersistedOrdinaryConversation(conv, nextMessages));
  }

  return { persisted, images };
}

function sortSummariesDesc(list: ConversationSummaryItem[]): ConversationSummaryItem[] {
  return list.sort((a, b) => {
    const bUpdated = Number(b.updatedAt) || 0;
    const aUpdated = Number(a.updatedAt) || 0;
    if (bUpdated !== aUpdated) return bUpdated - aUpdated;
    const bCreated = Number(b.createdAt) || 0;
    const aCreated = Number(a.createdAt) || 0;
    if (bCreated !== aCreated) return bCreated - aCreated;
    return a.id.localeCompare(b.id);
  });
}

function parseConversationIdList(raw: readonly unknown[]): ConversationId[] {
  const ids: ConversationId[] = [];
  for (const item of raw) {
    const id = parseConversationId(item);
    if (id) {
      ids.push(id);
    }
  }
  return ids;
}

export function patchSavedConversationSummaries(
  summary: ConversationSummaryItem,
  prunedIds: readonly ConversationId[] = []
): ConversationSummaryItem[] {
  const prunedSet = new Set<string>(prunedIds);
  const next = sortSummariesDesc([
    summary,
    ...chatSessionState.savedConversations.filter(
      (item) => item.id !== summary.id && !prunedSet.has(item.id)
    )
  ]);
  setSavedConversations(next);
  return next;
}

async function emitConversationSyncSignal(
  storage: StorageArea | undefined,
  signal: ConversationSyncSignalInput
): Promise<void> {
  if (!storage?.set) {
    return;
  }
  const payload: ConversationSyncSignal = {
    ...signal,
    seq: ++syncSignalSeq
  };
  try {
    await storage.set({ [CONVERSATIONS_SYNC_SIGNAL_KEY]: payload });
  } catch (error) {
    logWarn("[BILISCRIPT] failed to broadcast conversation sync signal", {
      op: signal.op,
      error: error instanceof Error ? error.message : String(error)
    });
  }
}

async function clearLegacyLocalHistoryKey(storage: StorageArea | undefined): Promise<void> {
  if (!storage) {
    return;
  }
  try {
    if (typeof storage.remove === "function") {
      await storage.remove(HISTORY_STORAGE_KEY);
    } else if (typeof storage.set === "function") {
      await storage.set({ [HISTORY_STORAGE_KEY]: [] });
    }
  } catch (error) {
    logWarn("[BILISCRIPT] failed to clear legacy local conversation history key", {
      error: error instanceof Error ? error.message : String(error)
    });
  }
}

async function migrateLegacyLocalHistoryIfNeeded(
  storage: StorageArea | undefined,
  store: SubtitleIdbStore
): Promise<void> {
  if (!storage?.get) {
    return;
  }
  const data = await storage.get([HISTORY_STORAGE_KEY]).catch((): Record<string, unknown> => ({}));
  const rawLegacy = data?.[HISTORY_STORAGE_KEY];
  if (!Array.isArray(rawLegacy) || rawLegacy.length === 0) {
    return;
  }

  const hydration = await hydrateRawConversations(rawLegacy, store);
  const legacyNormalized = normalizeConversations(hydration.hydratedRaw);
  if (legacyNormalized.length === 0) {
    await clearLegacyLocalHistoryKey(storage);
    return;
  }

  const { persisted, images } = extractImagesForAtomicWrite(legacyNormalized);
  await store.migrateLegacyConversationsAtomic({
    conversations: persisted,
    images
  });
  await clearLegacyLocalHistoryKey(storage);
}

async function lazyMigrateInlineImagesInIdb(
  conversation: StoredConversation,
  store: SubtitleIdbStore
): Promise<void> {
  const { persisted, images } = extractImagesForAtomicWrite([conversation]);
  const record = persisted[0];
  if (!record || images.length === 0) {
    return;
  }
  try {
    await store.upsertConversationAtomic({
      conversation: record,
      images,
      maxCount: 0
    });
  } catch (error) {
    logWarn("[BILISCRIPT] failed to persist lazily migrated chat image references to IndexedDB", {
      conversationId: conversation.id,
      migratedCount: images.length,
      error: error instanceof Error ? error.message : String(error)
    });
  }
}

let legacyGeneralMigrationDone = false;
let legacyGeneralMigrationPromise: Promise<void> | null = null;

async function migrateLegacyGeneralConversationsIfNeeded(
  store: SubtitleIdbStore,
  storage?: StorageArea,
  prefetchedMetas?: Awaited<ReturnType<SubtitleIdbStore["listConversationMetas"]>>
): Promise<boolean> {
  if (legacyGeneralMigrationDone) return false;
  if (!legacyGeneralMigrationPromise) {
    legacyGeneralMigrationPromise = (async () => {
      const metas = prefetchedMetas ?? await store.listConversationMetas();
      const legacyMetas = metas.filter(
        (meta) => meta.kind === "chat" && !meta.isVideoContext && !isGeneralMainStreamId(meta.id)
      );
      if (!legacyMetas.length) {
        legacyGeneralMigrationDone = true;
        return;
      }
      const rawLegacy = (
        await Promise.all(legacyMetas.map((meta) => store.getConversation(meta.id)))
      ).filter((item): item is NonNullable<typeof item> => Boolean(item));
      const hydration = await hydrateRawConversations(rawLegacy, store);
      const normalizedLegacy = normalizeConversations(hydration.hydratedRaw).filter(
        (item): item is Extract<typeof item, { kind: "chat" }> =>
          item.kind === "chat" && !item.isVideoContext && !isGeneralMainStreamId(item.id)
      );
      if (!normalizedLegacy.length) {
        legacyGeneralMigrationDone = true;
        return;
      }
      const rawMain = await store.getConversation(GENERAL_MAIN_STREAM_ID);
      let mainMessages: ChatSessionMessage[] = [];
      let mainCreatedAt = Date.now();
      let mainUpdatedAt = mainCreatedAt;
      let mainSummaryAnchor: PersistedConversationRecord["summaryAnchor"] | undefined;
      if (rawMain) {
        const mainHydration = await hydrateRawConversations([rawMain], store);
        const [normalizedMain] = normalizeConversations(mainHydration.hydratedRaw);
        if (normalizedMain?.kind === "chat") {
          mainMessages = normalizedMain.messages;
          mainCreatedAt = normalizedMain.createdAt;
          mainUpdatedAt = normalizedMain.updatedAt;
          mainSummaryAnchor = normalizedMain.summaryAnchor;
        }
      }
      const { messages, migratedIds } = mergeLegacyGeneralConversations(mainMessages, normalizedLegacy);
      const now = Date.now();
      const [mergedConv] = normalizeConversations([{
        id: GENERAL_MAIN_STREAM_ID,
        kind: "chat",
        title: "通用对话",
        contextKey: "general",
        contextTitle: "",
        contextUrl: "",
        isVideoContext: false,
        contextRef: { isVideoContext: false },
        createdAt: Math.min(mainCreatedAt, ...normalizedLegacy.map((item) => item.createdAt || now)),
        updatedAt: Math.max(mainUpdatedAt, ...normalizedLegacy.map((item) => item.updatedAt || 0), now),
        messages,
        ...(mainSummaryAnchor ? { summaryAnchor: mainSummaryAnchor } : {})
      }]);
      if (mergedConv) {
        const { persisted, images } = extractImagesForAtomicWrite([mergedConv]);
        const record = persisted[0];
        if (record) {
          await store.upsertConversationAtomic({ conversation: record, images });
        }
      }
      if (migratedIds.length) {
        await store.deleteConversationAtomic(migratedIds);
        const targetStorage = resolveDefaultLocalStorage(storage);
        await emitConversationSyncSignal(targetStorage, {
          op: "delete",
          originClientId: TAB_CLIENT_ID,
          deletedIds: parseConversationIdList(migratedIds)
        });
      }
      legacyGeneralMigrationDone = true;
    })().catch((error) => {
      logWarn("conversation-storage", "migrate legacy general conversations failed", {
        error: error instanceof Error ? error.message : String(error)
      });
    }).finally(() => {
      legacyGeneralMigrationPromise = null;
    });
  }
  await legacyGeneralMigrationPromise;
  return Boolean(
    prefetchedMetas?.some((meta) => meta.kind === "chat" && !meta.isVideoContext && !isGeneralMainStreamId(meta.id))
  );
}

export async function listConversationSummaries(
  storage?: StorageArea
): Promise<ConversationSummaryItem[]> {
  const store = resolveActiveSubtitleStore();
  const targetStorage = resolveDefaultLocalStorage(storage);
  await migrateLegacyLocalHistoryIfNeeded(targetStorage, store);
  let metas = await store.listConversationMetas();
  if (await migrateLegacyGeneralConversationsIfNeeded(store, targetStorage, metas)) {
    metas = await store.listConversationMetas();
  }
  const summaries = sortSummariesDesc(
    metas
      .map((meta) => toConversationSummaryItem(meta))
      .filter((item): item is ConversationSummaryItem => item !== null)
  );
  setSavedConversations(summaries);
  return summaries;
}

export async function readConversationById(
  id: string,
  storage?: StorageArea
): Promise<StoredConversation | null> {
  const store = resolveActiveSubtitleStore();
  const targetStorage = resolveDefaultLocalStorage(storage);
  await migrateLegacyLocalHistoryIfNeeded(targetStorage, store);
  if (isGeneralMainStreamId(id)) {
    await migrateLegacyGeneralConversationsIfNeeded(store, targetStorage);
  }
  const raw = await store.getConversation(id);
  if (!raw) {
    return null;
  }
  const hydration = await hydrateRawConversations([raw], store);
  const normalized = normalizeConversations(hydration.hydratedRaw);
  const item = normalized[0] ?? null;
  if (item && hydration.hasLegacyInlineImages && !hydration.readRpcFailed) {
    await lazyMigrateInlineImagesInIdb(item, store);
  }
  return item;
}

export async function countConversationHistory(storage?: StorageArea): Promise<number> {
  const store = resolveActiveSubtitleStore();
  const targetStorage = resolveDefaultLocalStorage(storage);
  await migrateLegacyLocalHistoryIfNeeded(targetStorage, store);
  return store.countConversations();
}

export interface SaveConversationEntryOptions {
  storage?: StorageArea;
  maxCount?: number;
  clientId?: string;
  clearSummaryAnchor?: boolean;
}

export async function saveConversationEntry(
  conversation: StoredConversation,
  options: SaveConversationEntryOptions = {}
): Promise<{
  conversation: StoredConversation | null;
  summary: ConversationSummaryItem | null;
  prunedIds: ConversationId[];
}> {
  const store = resolveActiveSubtitleStore();
  const targetStorage = resolveDefaultLocalStorage(options.storage);
  await migrateLegacyLocalHistoryIfNeeded(targetStorage, store);
  const normalizedList = normalizeConversations([conversation]);
  const normalized = normalizedList[0];
  if (!normalized) {
    return { conversation: null, summary: null, prunedIds: [] };
  }

  const { persisted, images } = extractImagesForAtomicWrite([normalized]);
  const record = persisted[0];
  if (!record) {
    return { conversation: null, summary: null, prunedIds: [] };
  }
  if (options.clearSummaryAnchor) {
    record.summaryAnchor = null;
  }

  let resolvedMaxCount = options.maxCount;
  if (resolvedMaxCount === undefined && !shouldRouteViaBackground()) {
    resolvedMaxCount = await resolveChatHistoryMaxCount();
  }

  const res = await store.upsertConversationAtomic({
    conversation: record,
    images,
    ...(resolvedMaxCount !== undefined ? { maxCount: resolvedMaxCount } : {})
  });
  const prunedIds = parseConversationIdList(res.prunedIds);
  const summary = toConversationSummaryItem(res.summary) ?? toConversationSummaryItem(normalized);
  if (summary) {
    patchSavedConversationSummaries(summary, prunedIds);
    await emitConversationSyncSignal(targetStorage, {
      op: "upsert",
      originClientId: options.clientId || TAB_CLIENT_ID,
      summary,
      ...(prunedIds.length > 0 ? { prunedIds } : {})
    });
  }

  return { conversation: normalized, summary, prunedIds };
}

export async function saveLiveTextToolRecordEntry(
  record: LiveTextToolRecord,
  options: { storage?: StorageArea; clientId?: string } = {}
): Promise<ConversationSummaryItem | null> {
  const store = resolveActiveSubtitleStore();
  const targetStorage = resolveDefaultLocalStorage(options.storage);
  await migrateLegacyLocalHistoryIfNeeded(targetStorage, store);
  const res = await store.upsertLiveTextToolItemAtomic({
    record
  });
  if (!res.summary) {
    return null;
  }
  const summary = toConversationSummaryItem(res.summary);
  if (!summary) {
    return null;
  }
  patchSavedConversationSummaries(summary);
  await emitConversationSyncSignal(targetStorage, {
    op: "upsert",
    originClientId: options.clientId || TAB_CLIENT_ID,
    summary
  });
  return summary;
}

export async function patchConversationSummaryAnchorEntry(
  input: PatchConversationSummaryAnchorInput
): Promise<PatchConversationSummaryAnchorResult> {
  return resolveActiveSubtitleStore().patchConversationSummaryAnchor(input);
}

export async function deleteConversationEntry(
  id: ConversationId | string,
  options: { storage?: StorageArea; clientId?: string } = {}
): Promise<ConversationId[]> {
  const store = resolveActiveSubtitleStore();
  const targetStorage = resolveDefaultLocalStorage(options.storage);
  await migrateLegacyLocalHistoryIfNeeded(targetStorage, store);
  const cleanId = parseConversationId(id);
  if (!cleanId) {
    return [];
  }
  const res = await store.deleteConversationAtomic([cleanId]);
  setSavedConversations(chatSessionState.savedConversations.filter((item) => item.id !== cleanId));
  await emitConversationSyncSignal(targetStorage, {
    op: "delete",
    originClientId: options.clientId || TAB_CLIENT_ID,
    deletedIds: [cleanId]
  });
  return parseConversationIdList(res.removedIds);
}

export async function deleteGeneralSegmentEntry(segmentId: string) {
  const id = GENERAL_MAIN_STREAM_ID;
  const store = resolveActiveSubtitleStore();
  const current = await readConversationById(id);
  if (current?.kind !== "chat") return null;
  const messages = extractSegmentMessages(current.messages, segmentId);
  if (!messages.length) return null;
  const ids = new Set(messages.map(message => message.id));
  const [summaryAnchor, progress] = await Promise.all([
    store.getGeneralSegmentAnchor(segmentId), store.getQuizProgress(id)
  ]);
  const answers = progress.filter(row => ids.has(row.messageId));
  const { persisted, images } = extractImagesForAtomicWrite([{ ...current, messages }]);
  const record = persisted[0];
  if (!record?.messages?.length) return null;

  async function refresh(): Promise<ChatSessionMessage[]> {
    const latest = await readConversationById(id);
    const summary = latest && toConversationSummaryItem(latest);
    const storage = resolveDefaultLocalStorage();
    if (latest?.kind === "chat" && summary) {
      patchSavedConversationSummaries(summary);
      await emitConversationSyncSignal(storage, { op: "upsert", originClientId: TAB_CLIENT_ID, summary });
      return latest.messages;
    }
    setSavedConversations(chatSessionState.savedConversations.filter(item => item.id !== id));
    await emitConversationSyncSignal(storage, { op: "delete", originClientId: TAB_CLIENT_ID, deletedIds: [id] });
    return [];
  }

  await store.deleteConversationAtomic([id], segmentId);
  const appendTurn = { messages: record.messages };
  return {
    messages: await refresh(),
    async undo() {
      await store.upsertConversationAtomic({
        conversation: { ...record, updatedAt: Date.now() }, images, appendTurn, maxCount: 0
      });
      if (summaryAnchor) await store.patchConversationSummaryAnchor({ id, segmentId, summaryAnchor });
      await Promise.all(answers.map(row => store.patchQuizProgress(id, row)));
      return refresh();
    }
  };
}

export async function clearConversationHistory(
  options: { storage?: StorageArea; clientId?: string } = {}
): Promise<ConversationId[]> {
  const store = resolveActiveSubtitleStore();
  const targetStorage = resolveDefaultLocalStorage(options.storage);
  await clearLegacyLocalHistoryKey(targetStorage);
  const res = await store.clearConversationsAtomic();
  setSavedConversations([]);
  await emitConversationSyncSignal(targetStorage, {
    op: "clear",
    originClientId: options.clientId || TAB_CLIENT_ID
  });
  return parseConversationIdList(res.removedIds);
}

export async function pruneConversationHistoryToLimit(
  maxCount: number,
  options: { storage?: StorageArea; clientId?: string } = {}
): Promise<PruneConversationsResult> {
  const store = resolveActiveSubtitleStore();
  const targetStorage = resolveDefaultLocalStorage(options.storage);
  await migrateLegacyLocalHistoryIfNeeded(targetStorage, store);
  const result = await store.pruneConversationsToLimit(maxCount);
  const removedIds = parseConversationIdList(result.removedIds);
  if (removedIds.length > 0) {
    const removedSet = new Set<string>(removedIds);
    const nextMemory = chatSessionState.savedConversations.filter((item) => !removedSet.has(item.id));
    setSavedConversations(nextMemory);
    let detachedCurrent = false;
    if (chatSessionState.currentConversationId && removedSet.has(chatSessionState.currentConversationId)) {
      detachConversationIdentity();
      applyLiveContextToMain();
      detachedCurrent = true;
    }
    contentEventBus.emit("chat:history-pruned", {
      removedIds,
      detachedCurrent
    });
    await emitConversationSyncSignal(targetStorage, {
      op: "delete",
      originClientId: options.clientId || TAB_CLIENT_ID,
      deletedIds: removedIds
    });
  }
  return result;
}
