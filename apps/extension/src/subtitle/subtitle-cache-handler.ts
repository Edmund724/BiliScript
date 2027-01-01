import { forgetGeneralSessions } from "../general/registry.js";
import { isRecord } from "@biliscript/core/shared/record";
import { BACKGROUND_BATCH_KEY } from "../chat/background-batch-protocol.js";
import { ASR_RECOVERY_KEY } from "../asr/recovery-protocol.js";
import { createAsrRecoveryStore } from "../asr/recovery-store.js";
import { toConversationSummaryItem } from "@biliscript/core/ai/conversation-types";
import { isOffscreenDocumentSender } from "../core/offscreen-host.js";
import { BACKGROUND_BATCH_ORIGIN, CONVERSATIONS_SYNC_SIGNAL_KEY, SUBTITLE_LIBRARY_PORTS } from "../shared/messaging-protocol.js";
import { defineStorageMessageFamily } from "@biliscript/core/settings/storage-message-family";
import { normalizeLiveTextToolRecord } from "@biliscript/core/settings/live-text-tool-history";
import {
  chatImageToDataUrl,
  defaultSubtitleIdbStore,
  isAiArtifactFamily,
  type ChatImageRecord,
  type SubtitleIdbStore
} from "./idb-store.js";
import type {
  SubtitleCacheErrorResponse,
  SubtitleCacheMessage,
  SubtitleCacheResponse,
  SubtitleCacheResponseMap,
  SubtitleLibraryPort,
  WireChatImageRecord
} from "../shared/messaging-protocol.js";

export interface SubtitleCacheHandlerOptions {
  resolveVideoCacheMaxBytes?: () => Promise<number>;
  resolveChatHistoryMaxCount?: () => Promise<number>;
}

const str = (v: unknown): string => String(v || "");
function ok(): { ok: true; handled: true };
function ok<T extends object>(extra: T): { ok: true; handled: true } & T;
function ok(extra?: object): { ok: true; handled: true } & Record<string, unknown> {
  return extra ? { ok: true, handled: true, ...extra } : { ok: true, handled: true };
}
const fail = (error: string): SubtitleCacheErrorResponse => ({ ok: false, handled: true, error });

function isPositiveInteger(value: unknown): boolean {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0;
}

function isGeneralMessageQuery(value: unknown): boolean {
  if (!isRecord(value)) return false;
  if ("ids" in value) return Array.isArray(value.ids) && value.ids.every(id => typeof id === "string" && !!id);
  if ("sequences" in value) return Array.isArray(value.sequences) && value.sequences.every(isPositiveInteger);
  if ("segmentId" in value) return typeof value.segmentId === "string" && !!value.segmentId;
  if ("around" in value) return typeof value.around === "string" && !!value.around &&
    (value.radius === 0 || isPositiveInteger(value.radius));
  if ("recent" in value) return isPositiveInteger(value.recent) && (value.before === undefined || isPositiveInteger(value.before));
  return isPositiveInteger(value.dirty);
}

function toWireChatImage(rec: ChatImageRecord | null): WireChatImageRecord | null {
  if (!rec) return null;
  return {
    id: rec.id,
    conversationId: rec.conversationId,
    bvid: rec.bvid,
    mime: rec.mime,
    ...(rec.name !== undefined ? { name: rec.name } : {}),
    ...(rec.kind !== undefined ? { kind: rec.kind } : {}),
    dataUrl: chatImageToDataUrl(rec.mime, rec.data),
    byteLength: rec.byteLength,
    estimatedBytes: rec.estimatedBytes,
    createdAt: rec.createdAt,
    updatedAt: rec.updatedAt
  };
}

async function notifyAsrRecovery() {
  await chrome.storage.local.set({ [ASR_RECOVERY_KEY]: crypto.randomUUID() });
}

export const defaultAsrRecovery = createAsrRecoveryStore(defaultSubtitleIdbStore, notifyAsrRecovery);

function* libraryChunks(rows: readonly unknown[]) {
  const limit = 512 * 1024;
  let pending = "";
  for (const row of rows) {
    pending += JSON.stringify(row) + "\n";
    while (pending.length >= limit) {
      yield pending.slice(0, limit);
      pending = pending.slice(limit);
    }
  }
  if (pending) yield pending;
}

function isSubtitleLibraryPort(name: string): name is SubtitleLibraryPort {
  return Object.hasOwn(SUBTITLE_LIBRARY_PORTS, name);
}

export function attachSubtitleLibraryPort(port: chrome.runtime.Port, store: SubtitleIdbStore): boolean {
  if (!isSubtitleLibraryPort(port.name)) return false;
  if (!isOffscreenDocumentSender(port.sender ?? {})) {
    port.disconnect();
    return true;
  }
  const op = SUBTITLE_LIBRARY_PORTS[port.name];
  let closed = false;
  let chunks: Generator<string> | undefined;
  const sendNext = () => {
    if (!chunks) return;
    try {
      const part = chunks.next();
      if (part.done) chunks = undefined;
      port.postMessage(part.done ? null : part.value);
    } catch {
      chunks = undefined;
      port.disconnect();
    }
  };
  port.onDisconnect.addListener(() => {
    closed = true;
    chunks = undefined;
  });
  port.onMessage.addListener(sendNext);
  void store[op]().then(rows => {
    if (closed) return;
    chunks = libraryChunks(rows);
    sendNext();
  }, () => port.disconnect());
  return true;
}

export function createSubtitleCacheHandler(
  store: SubtitleIdbStore = defaultSubtitleIdbStore,
  options: SubtitleCacheHandlerOptions = {}
): (
  message: SubtitleCacheMessage,
  sender: unknown,
  sendResponse: (response: SubtitleCacheResponse) => void
) => void {
  let maxBytesSynced = false;
  let announcedBatch = "";
  const recover = store === defaultSubtitleIdbStore ? defaultAsrRecovery : createAsrRecoveryStore(store, notifyAsrRecovery);
  let syncMaxBytesPromise: Promise<void> | null = null;

  async function ensureVideoCacheMaxBytesSynced(): Promise<void> {
    const resolveMaxBytes = options.resolveVideoCacheMaxBytes;
    if (maxBytesSynced || typeof resolveMaxBytes !== "function") return;
    if (!syncMaxBytesPromise) {
      syncMaxBytesPromise = (async () => {
        try {
          const bytes = await resolveMaxBytes();
          if (Number.isFinite(bytes) && bytes > 0) store.syncVideoCacheMaxBytes(bytes);
          maxBytesSynced = true;
        } catch {
        } finally {
          syncMaxBytesPromise = null;
        }
      })();
    }
    await syncMaxBytesPromise;
  }

  return defineStorageMessageFamily<SubtitleCacheMessage, SubtitleCacheResponse, SubtitleCacheResponseMap>({
    type: "subtitle-cache",
    unknownOpText: "不支持的字幕缓存操作：",
    ops: {
      "asr-recovery": async m => ok({ recovery: await recover(m.request) }),
      "get-page": async (m) => ok({ page: await store.getPageRecord(str(m.bvid), str(m.cid)) }),
      "remember-track": async (m) => {
        await store.rememberTrack(str(m.bvid), str(m.cid), str(m.trackId));
        return ok({});
      },
      "list-page-headers": async () => ok({ headers: await store.listPageHeaders() }),
      "list-pages": async () => ok({ pages: await store.listPageRecords() }),
      "update-page-meta": async (m) => ok({
        updated: await store.updatePageMeta({
          bvid: str(m.bvid),
          cid: str(m.cid),
          ...(m.site ? { site: m.site } : {}),
          ...(typeof m.title === "string" ? { title: m.title } : {}),
          ...(typeof m.coverUrl === "string" ? { coverUrl: m.coverUrl } : {})
        })
      }),
      "get-raw": async (m) => ok({ items: await store.getRawTrack(str(m.bvid), str(m.cid), str(m.trackKey)) }),
      "put-raw": async (m) => {
        await ensureVideoCacheMaxBytesSynced();
        const res = await store.putRawTrack({
          bvid: str(m.bvid),
          cid: str(m.cid),
          trackKey: str(m.trackKey),
          ...(m.lang ? { lang: m.lang } : {}),
          ...(m.kind ? { kind: m.kind } : {}),
          ...(m.edited === true ? { edited: true } : {}),
          items: Array.isArray(m.items) ? m.items : []
        });
        return res.ok
          ? ok({
              evictedIds: res.evictedIds,
              ...(res.estimatedBytes !== undefined ? { estimatedBytes: res.estimatedBytes } : {})
            })
          : fail(res.error?.message || "写入原生字幕缓存失败");
      },
      "get-segmented": async (m) =>
        ok({ items: await store.getSegmentedTrack(str(m.bvid), str(m.cid), str(m.trackKey), str(m.segmentationSig)) }),
      "put-segmented": async (m) => {
        await ensureVideoCacheMaxBytesSynced();
        const res = await store.putSegmentedTrack({
          bvid: str(m.bvid),
          cid: str(m.cid),
          trackKey: str(m.trackKey),
          segmentationSig: str(m.segmentationSig),
          items: Array.isArray(m.items) ? m.items : []
        });
        return res.ok
          ? ok({
              evictedIds: res.evictedIds,
              ...(res.estimatedBytes !== undefined ? { estimatedBytes: res.estimatedBytes } : {})
            })
          : fail(res.error?.message || "写入重断句缓存失败");
      },
      "get-translated": async (m) =>
        ok({ items: await store.getTranslatedTrack(str(m.bvid), str(m.cid), str(m.sourceTrackKey), str(m.targetLang), m.translationSig) }),
      "upsert-translated": async (m) => {
        await ensureVideoCacheMaxBytesSynced();
        const res = await store.upsertTranslatedTrack({
          bvid: str(m.bvid),
          cid: str(m.cid),
          sourceTrackKey: str(m.sourceTrackKey),
          targetLang: str(m.targetLang),
          translationSig: str(m.translationSig),
          ...(m.mode ? { mode: m.mode } : {}),
          items: Array.isArray(m.items) ? m.items : [],
          ...(m.replaceRange ? { replaceRange: m.replaceRange } : {})
        });
        return res.ok
          ? ok({
              evictedIds: res.evictedIds,
              ...(res.estimatedBytes !== undefined ? { estimatedBytes: res.estimatedBytes } : {})
            })
          : fail(res.error?.message || "写入译文缓存失败");
      },
      "delete-entry": async (m) => {
        await store.deleteTrackEntry({ bvid: str(m.bvid), cid: str(m.cid), tier: m.tier || "rawTracks", key: str(m.key) });
        return ok();
      },
      "prune-asr": async (m) =>
        ok({
          removedKeys: await store.pruneAsrVariants({
            bvid: str(m.bvid),
            cid: str(m.cid),
            ...(m.keepTrackKey !== undefined ? { keepTrackKey: m.keepTrackKey } : {})
          })
        }),
      "clear-translated": async (m) =>
        ok({
          removedKeys: await store.clearTranslatedTracksForPage({
            bvid: str(m.bvid),
            cid: str(m.cid),
            ...(m.sourceTrackKey !== undefined ? { sourceTrackKey: m.sourceTrackKey } : {}),
            ...(m.targetLang !== undefined ? { targetLang: m.targetLang } : {})
          })
        }),
      "get-ai-artifact": async (m) => ok({ artifact: await store.getAiArtifact(str(m.key)) }),
      "get-ai-artifacts": async (m) => ok({ artifacts: await store.getAiArtifactsMany(Array.isArray(m.keys) ? m.keys : []) }),
      "put-ai-artifact": async (m) => {
        await ensureVideoCacheMaxBytesSynced();
        const res = await store.putAiArtifact({
          key: str(m.key),
          ...(isAiArtifactFamily(m.family) ? { family: m.family } : {}),
          ...(m.bvid !== undefined ? { bvid: String(m.bvid) } : {}),
          ...(m.cid !== undefined ? { cid: String(m.cid) } : {}),
          payload: m.payload,
          ...(m.createdAt !== undefined ? { createdAt: m.createdAt } : {}),
          ...(m.updatedAt !== undefined ? { updatedAt: m.updatedAt } : {}),
          ...(m.lastUsedAt !== undefined ? { lastUsedAt: m.lastUsedAt } : {})
        });
        return res.ok
          ? ok({
              evictedKeys: res.evictedKeys,
              ...(res.estimatedBytes !== undefined ? { estimatedBytes: res.estimatedBytes } : {})
            })
          : fail(res.error?.message || "写入 AI 产物缓存失败");
      },
      "delete-ai-artifact": async (m) => ok({ deleted: await store.deleteAiArtifact(str(m.key)) }),
      "list-ai-artifacts": async (m) =>
        ok({
          artifacts: isAiArtifactFamily(m.family)
            ? await store.listAiArtifactsByFamilyBvid(m.family, str(m.bvid), m.keyPrefix ? String(m.keyPrefix) : "")
            : []
        }),
      "clear-video": async (m) => {
        const res = await store.clearVideo(str(m.bvid), m.cid !== undefined && m.cid !== "" ? String(m.cid) : undefined);
        return ok({ removedPageIds: res.removedPageIds, removedArtifactKeys: res.removedArtifactKeys });
      },
      "get-chat-image": async (m) => ok({ chatImage: toWireChatImage(await store.getChatImage(str(m.id))) }),
      "get-chat-images": async (m) =>
        ok({ chatImages: (await store.getChatImagesMany(Array.isArray(m.ids) ? m.ids : [])).map(toWireChatImage) }),
      "put-chat-image": async (m) => {
        const input = m.chatImage;
        if (!input || typeof input !== "object") return fail("缺少对话图片写入参数");
        const res = await store.putChatImage({
          id: str(input.id),
          conversationId: str(input.conversationId),
          ...(input.bvid !== undefined ? { bvid: String(input.bvid) } : {}),
          ...(input.cid !== undefined ? { cid: String(input.cid) } : {}),
          ...(input.site !== undefined ? { site: input.site } : {}),
          mime: typeof input.mime === "string" ? input.mime : "",
          ...(typeof input.name === "string" && input.name.trim() ? { name: input.name.trim() } : {}),
          ...(input.kind === "text" || input.kind === "image" ? { kind: input.kind } : {}),
          ...(typeof input.dataUrl === "string" ? { dataUrl: input.dataUrl } : {}),
          ...(typeof input.data === "string" ? { data: input.data } : {}),
          ...(input.createdAt !== undefined ? { createdAt: input.createdAt } : {}),
          ...(input.updatedAt !== undefined ? { updatedAt: input.updatedAt } : {})
        });
        return res.ok
          ? ok({
              evictedIds: res.evictedIds,
              ...(res.estimatedBytes !== undefined ? { estimatedBytes: res.estimatedBytes } : {})
            })
          : fail(res.error?.message || "写入对话图片缓存失败");
      },
      "delete-chat-images": async (m) => ok({ removedIds: await store.deleteChatImages(Array.isArray(m.ids) ? m.ids : []) }),
      "delete-chat-images-by-conversations": async (m) =>
        ok({ removedIds: await store.deleteChatImagesByConversationIds(Array.isArray(m.conversationIds) ? m.conversationIds : []) }),
      "prune-chat-images": async (m) =>
        ok({
          removedIds: await store.pruneChatImages({
            validConversationIds: Array.isArray(m.validConversationIds) ? m.validConversationIds : [],
            ...(Array.isArray(m.keepImageIds) ? { keepImageIds: m.keepImageIds } : {})
          })
        }),
      "clear-chat-images": async () => ok({ removedIds: await store.clearAllChatImages() }),
      "get-conversation-bytes": async () => ok({ bytes: await store.getConversationBytes() }),
      "clear-video-cache": async () => {
        await store.clearVideoCache();
        return ok({});
      },
      "get-chat-attachments-usage": async () => ok({ usage: await store.getChatAttachmentsUsage() }),
      "get-video-cache-usage": async () => {
        await ensureVideoCacheMaxBytesSynced();
        return ok({ usage: await store.getVideoCacheUsage() });
      },
      "set-video-cache-limit": async (m) => {
        const maxBytes = Number(m.maxBytes);
        if (!Number.isFinite(maxBytes) || maxBytes <= 0) return fail("无效的缓存上限参数");
        maxBytesSynced = true;
        const res = await store.setVideoCacheMaxBytes(maxBytes);
        return ok({ evictedPageIds: res.evictedPageIds, evictedKeys: res.evictedArtifactKeys, usage: res.usage });
      },
      "get-general-segment-anchor": async (m) => ok({ summaryAnchor: await store.getGeneralSegmentAnchor(str(m.segmentId)) }),
      "read-general-index": async (m) => ok({
        entries: await store.readGeneralIndex(Array.isArray(m.keys) ? m.keys.filter(k => typeof k === "string") : [])
      }),
      "read-general-messages": async (m) => {
        if (!isGeneralMessageQuery(m.query)) return fail("无效的通用对话查询参数");
        return ok({ rows: await store.readGeneralMessages(m.query) });
      },
      "repair-general-index": async (m) => {
        if (!Array.isArray(m.sequences) || !m.sequences.every(isPositiveInteger)) return fail("无效的通用对话索引序号");
        await store.repairGeneralIndex(m.sequences);
        return ok();
      },
      "get-conversation": async (m) => ok({ conversation: await store.getConversation(str(m.id)) }),
      "list-conversation-metas": async () => ok({ conversationMetas: await store.listConversationMetas() }),
      "search-conversation-messages": async (m) => ok({
        hits: await store.searchConversationMessages(Array.isArray(m.ids) ? m.ids : [], str(m.query))
      }),
      "list-conversations": async () => ok({ conversations: await store.listConversations() }),
      "count-conversations": async () => ok({ count: await store.countConversations() }),
      "put-conversation": async (m) => {
        if (!m.conversation || typeof m.conversation !== "object") return fail("缺少对话写入参数");
        await store.putConversation(m.conversation);
        return ok();
      },
      "put-conversations": async (m) => {
        await store.putConversationsMany(Array.isArray(m.conversations) ? m.conversations : []);
        return ok();
      },
      "delete-conversations": async (m) => ok({ removedIds: await store.deleteConversations(Array.isArray(m.ids) ? m.ids : []) }),
      "clear-conversations": async () => ok({ removedIds: await store.clearAllConversations() }),
      "prune-conversations": async (m) => {
        const res = await store.pruneConversationsToLimit(Number(m.maxCount ?? 0));
        return ok({ removedIds: res.removedIds, keptCount: res.keptCount });
      },
      "upsert-conversation-atomic": async (m) => {
        if (!m.conversation || typeof m.conversation !== "object") return fail("缺少对话写入参数");
        if (m.appendTurn !== undefined && (!Array.isArray(m.appendTurn?.messages) || !m.appendTurn.messages.length)) {
          return fail("缺少本轮对话消息");
        }
        if (m.appendTurn?.replaceMessageId !== undefined && typeof m.appendTurn.replaceMessageId !== "string") {
          return fail("无效的编辑消息 ID");
        }
        let maxCount = 0;
        if (m.maxCount !== undefined) {
          const explicit = Math.floor(Number(m.maxCount));
          maxCount = Number.isFinite(explicit) && explicit > 0 ? explicit : 0;
        } else if (typeof options.resolveChatHistoryMaxCount === "function") {
          const configured = Math.floor(Number(await options.resolveChatHistoryMaxCount().catch(() => 0)));
          maxCount = Number.isFinite(configured) && configured > 0 ? configured : 0;
        }
        const res = await store.upsertConversationAtomic({
          conversation: m.conversation,
          ...(m.replaceSummaries !== undefined ? { replaceSummaries: m.replaceSummaries } : {}),
          images: Array.isArray(m.chatImages) ? m.chatImages : [],
          maxCount,
          ...(m.appendTurn ? { appendTurn: m.appendTurn } : {})
        });
        if (m.backgroundBatch) {
          await chrome.storage.local.set({
            [CONVERSATIONS_SYNC_SIGNAL_KEY]: {
              op: "upsert", summary: toConversationSummaryItem(res.summary), prunedIds: res.prunedIds,
              seq: res.summary.updatedAt, originClientId: BACKGROUND_BATCH_ORIGIN
            }
          }).catch(() => {});
        }
        return ok({ summary: res.summary, prunedIds: res.prunedIds });
      },
      "upsert-live-text-tool-item-atomic": async (m) => {
        if (!m.liveTextToolRecord || typeof m.liveTextToolRecord !== "object") {
          return fail("缺少伴看记录写入参数");
        }
        const normalized = normalizeLiveTextToolRecord(m.liveTextToolRecord);
        if (!normalized) {
          return ok({ summary: null });
        }
        const res = await store.upsertLiveTextToolItemAtomic({
          record: normalized,
          ...(m.maxRecordsPerVideo !== undefined ? { maxRecordsPerVideo: m.maxRecordsPerVideo } : {})
        });
        return ok({ summary: res.summary });
      },
      "get-quiz-progress": async (m) => ok({ progress: await store.getQuizProgress(str(m.id)) }),
      "patch-quiz-progress": async (m) => {
        await store.patchQuizProgress(str(m.id), m.patch);
        return ok({});
      },
      "patch-conversation-summary-anchor": async (m) => {
        if (!m.id || !m.summaryAnchor || typeof m.summaryAnchor !== "object") {
          return fail("缺少摘要锚点更新参数");
        }
        const res = await store.patchConversationSummaryAnchor({
          id: str(m.id),
          summaryAnchor: m.summaryAnchor,
          ...(typeof m.segmentId === "string" ? { segmentId: m.segmentId } : {}),
          ...(Array.isArray(m.expectedCoveredMessageIds)
            ? { expectedCoveredMessageIds: m.expectedCoveredMessageIds }
            : {}),
          ...(typeof m.expectedBoundaryContent === "string"
            ? { expectedBoundaryContent: m.expectedBoundaryContent }
            : {})
        });
        return ok({
          updated: res.updated,
          ...(res.summaryAnchor ? { summaryAnchor: res.summaryAnchor } : {})
        });
      },
      "delete-conversation-atomic": async (m) => {
        const res = await store.deleteConversationAtomic(Array.isArray(m.ids) ? m.ids : [], m.segmentId);
        if (m.segmentId === undefined) forgetGeneralSessions(res.removedIds);
        return ok({ removedIds: res.removedIds, removedImageIds: res.removedImageIds });
      },
      "clear-conversations-atomic": async () => {
        const res = await store.clearConversationsAtomic();
        forgetGeneralSessions();
        return ok({ removedIds: res.removedIds, removedImageIds: res.removedImageIds });
      },
      "migrate-legacy-conversations": async (m) => {
        const res = await store.migrateLegacyConversationsAtomic({
          conversations: Array.isArray(m.conversations) ? m.conversations : [],
          images: Array.isArray(m.chatImages) ? m.chatImages : []
        });
        return ok({ migrated: res.migrated, importedCount: res.importedCount });
      },
      "get-note-highlights": async (m) => ok({ noteHighlights: await store.getNoteHighlights(str(m.videoKey)) }),
      "put-note-highlights": async (m) => {
        if (!m.noteHighlights || typeof m.noteHighlights !== "object") return fail("缺少划词高亮写入参数");
        await store.putNoteHighlights(m.noteHighlights);
        return ok();
      },
      "put-note-highlights-many": async (m) => {
        await store.putNoteHighlightsMany(Array.isArray(m.noteHighlightsList) ? m.noteHighlightsList : [], m.markMetaKey, m.markMetaValue);
        return ok();
      },
      "delete-note-highlights": async (m) => ok({ deleted: await store.deleteNoteHighlights(str(m.videoKey)) }),
      "list-note-highlights": async () => ok({ noteHighlightsList: await store.listNoteHighlights() }),
      "get-note-draft": async (m) => ok({ noteDraft: await store.getNoteDraft(str(m.draftKey)) }),
      "put-note-draft": async (m) => {
        if (!m.noteDraft || typeof m.noteDraft !== "object") return fail("缺少笔记草稿写入参数");
        await store.putNoteDraft(m.noteDraft);
        return ok();
      },
      "delete-note-draft": async (m) => ok({ deleted: await store.deleteNoteDraft(str(m.draftKey)) }),
      "list-note-drafts": async () => ok({ noteDraftsList: await store.listNoteDrafts() }),
      "get-store-meta": async (m) => ok({ metaValue: await store.getStoreMeta(str(m.key)) }),
      "put-store-meta": async (m) => {
        await store.putStoreMeta(str(m.key), m.metaValue);
        if (m.key === BACKGROUND_BATCH_KEY && isRecord(m.metaValue) &&
            typeof m.metaValue.id === "string" && announcedBatch !== m.metaValue.id) {
          const id = m.metaValue.id;
          await chrome.storage.local.set({ [BACKGROUND_BATCH_KEY]: id }).then(() => { announcedBatch = id; }, () => {});
        }
        return ok();
      },
      "delete-store-meta": async (m) => {
        await store.deleteStoreMeta(str(m.key));
        if (m.key === BACKGROUND_BATCH_KEY) {
          announcedBatch = "";
          await chrome.storage.local.remove(BACKGROUND_BATCH_KEY).catch(() => {});
        }
        return ok();
      }
    }
  });
}
