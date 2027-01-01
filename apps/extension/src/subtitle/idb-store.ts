import { isSummaryAnchorValidForMessages } from "@biliscript/core/ai/compaction";
import {
  GENERAL_MAIN_STREAM_ID,
  isGeneralMainStreamId,
  isReplaceableSummary,
  type SummaryReplacementCandidate
} from "@biliscript/core/ai/conversation-types";
import { applyGeneralIndexChanges, DamagedIndex } from "@biliscript/core/ai/general-index";
import type { GeneralIndexStore } from "@biliscript/core/ai/general-history-port";
import { generalSegmentAnchor, restoreGeneralSegments } from "@biliscript/core/ai/general-stream";
import {
  appendGeneralTurn, prepareGeneralIndexBatch, clearChatStreams, GENERAL_INDEX_STORES,
  CHAT_STREAM_STORES, loadChatBody, readGeneralMessages, replaceChatStream, requeueGeneralIndex, segmentPrefix,
  deleteChatStream, isSingleSegment, scopeRange, writeChatRows
} from "./idb-general.js";
import { idbReq, walkCursor, walkKeyCursor } from "./idb-request.js";
import { quizMessageId, type QuizProgress } from "@biliscript/core/ai/quiz-progress";
import { parseConversationId, parseVideoKey } from "@biliscript/core/shared/brand";
import { findConversationExcerpt } from "@biliscript/core/ai/conversation-search";
import { compactDanmakuDigest } from "@biliscript/core/shared/danmaku-digest";
import {
  LIVE_TEXT_TOOL_HISTORY_KIND,
  MAX_LIVE_TEXT_TOOL_RECORDS_PER_VIDEO,
  normalizeLiveTextToolHistoryEntry,
  normalizeLiveTextToolRecord
} from "@biliscript/core/settings/live-text-tool-history";
import type { SettledLiveTextToolRecord } from "../live/live-text-tool-records.js";
import { normalizeSiteId } from "@biliscript/reader/shared/site";
import { fromLegacyVideoStoragePair, toVideoStorageIdentity } from "@biliscript/core/shared/video-ref";
import { isAsrVariantSourceKey, isLocalSubtitleOrigin, LOCAL_SUBTITLE_ORIGINS, localSourcePrefix, localTrackPrefix } from "@biliscript/core/subtitle/source-key";
import {
  AI_ARTIFACTS_IDB_STORE,
  AI_ARTIFACTS_INDEX_BVID,
  AI_ARTIFACTS_INDEX_FAMILY_BVID,
  AI_ARTIFACTS_INDEX_LAST_USED,
  AI_ARTIFACT_FAMILY_KEEP_VIDEOS,
  CHAT_ATTACHMENTS_LEDGER_META_KEY,
  CHAT_IMAGES_IDB_STORE,
  CHAT_IMAGES_INDEX_BVID,
  CHAT_IMAGES_INDEX_CONVERSATION_ID,
  CONVERSATION_MESSAGES_IDB_STORE,
  GENERAL_MESSAGES_IDB_STORE,
  GENERAL_SEGMENTS_IDB_STORE,
  GENERAL_REF_COUNTS_IDB_STORE,
  GENERAL_PENDING_IDB_STORE,
  GENERAL_SEQUENCE_INDEX,
  GENERAL_SCOPE_INDEX,
  GENERAL_SEGMENT_INDEX,
  GENERAL_SEGMENT_ANCHORS_IDB_STORE,
  GENERAL_SEARCH_INDEX_IDB_STORE,
  QUIZ_PROGRESS_IDB_STORE,
  CONVERSATION_META_IDB_STORE,
  CONVERSATION_META_INDEX_CONTEXT_KEY,
  CONVERSATION_META_INDEX_UPDATED_AT,
  CONVERSATIONS_V1_MIGRATED_META_KEY,
  DEFAULT_SUBTITLE_CACHE_MAX_BYTES,
  NOTE_DRAFTS_IDB_STORE,
  NOTE_DRAFTS_INDEX_BVID,
  NOTE_DRAFTS_INDEX_UPDATED_AT,
  NOTE_HIGHLIGHTS_IDB_STORE,
  NOTE_HIGHLIGHTS_INDEX_UPDATED_AT,
  STORE_META_IDB_STORE,
  SUBTITLE_IDB_BVID_INDEX,
  SUBTITLE_IDB_LAST_USED_INDEX,
  SUBTITLE_IDB_NAME,
  SUBTITLE_IDB_STORE,
  SUBTITLE_IDB_VERSION,
  SUBTITLE_TRACKS_IDB_STORE,
  SUBTITLE_TRACKS_INDEX_PAGE_ID,
  USER_SUBTITLE_PAGES_IDB_STORE,
  USER_SUBTITLE_TRACKS_IDB_STORE,
  VIDEO_CACHE_LEDGER_META_KEY,
  VIDEO_NOTE_DRAFT_SUFFIX,
  base64ToChatImageBlob,
  buildSegmentedTrackMapKey,
  buildSubtitlePageId,
  buildSubtitleTrackId,
  buildTranslatedTrackMapKey,
  chatImageBlobToBase64,
  chatImageDataUrlToParts,
  createEmptyLedger,
  estimateAiArtifactRecordBytes,
  estimateChatImageRecordBytes,
  estimateJsonBytes,
  estimatePageHeaderBytes,
  estimateRecordBytes,
  getSharedMemoryDbs,
  inferStorageSite,
  isAiArtifactFamily,
  isBlobLike,
  isFiniteNumber,
  isPlainObject,
  mergeTranslatedItems,
  parseAiArtifactKey,
  registerDefaultDirectSubtitleStore,
  resolveVideoStorageIdentity,
  sanitizeMonolingualItems,
  sanitizeTranslatedItems,
  type AiArtifactFamily,
  type AiArtifactRecord,
  type AiArtifactWriteResult,
  type ChatAttachmentKind,
  type ChatAttachmentsLedgerRecord,
  type ChatAttachmentsUsage,
  type ChatImageRecord,
  type ChatImageWriteResult,
  type ClearVideoResult,
  type ConversationMessagesRecord,
  type ConversationMetaRecord,
  type ConversationSearchHit,
  type ConversationSummaryAnchor,
  type DeleteConversationAtomicResult,
  type MigrateLegacyConversationsInput,
  type MigrateLegacyConversationsResult,
  type NoteDraftStoreRecord,
  type NoteHighlightBucketRecord,
  type NoteHighlightRecordItem,
  type PatchConversationSummaryAnchorInput,
  type PatchConversationSummaryAnchorResult,
  type PersistedConversationImageEntry,
  type PersistedConversationMessage,
  type PersistedConversationRecord,
  type PruneConversationsResult,
  type PutAiArtifactInput,
  type PutChatImageInput,
  type RawSubtitleTrackRecord,
  type RawSubtitleTrackRow,
  type SegmentedSubtitleTrackRecord,
  type SegmentedSubtitleTrackRow,
  type SharedMemDbState,
  type SharedMemStoreState,
  type StoreMetaRecord,
  type StoredChatImageRecord,
  type SubtitleIdbStore,
  type SubtitleIdbStoreOptions,
  type SubtitlePageHeaderRecord,
  type SubtitlePageRecord,
  type SubtitleStoreWriteContext,
  type SubtitleStoreWriteInterceptor,
  type SubtitleStoreWriteResult,
  type SubtitleTrackRow,
  type SubtitleTrackStorageKind,
  type SubtitleTrackTier,
  type TranslatedSubtitleTrackRecord,
  type UpdatePageMetaInput,
  type TranslatedSubtitleTrackRow,
  type UpsertConversationAtomicInput,
  type UpsertConversationAtomicResult,
  type UpsertLiveTextToolItemAtomicInput,
  type UpsertLiveTextToolItemAtomicResult,
  type VideoCacheLedgerRecord,
  type VideoCacheLimitUpdateResult,
  type VideoCacheUsage
} from "./idb-leaf.js";

export * from "./idb-leaf.js";

const LEGACY_CONVERSATIONS_IDB_STORE = "conversations";
const LEGACY_AI_ARTIFACTS_INDEX_FAMILY_LAST_USED = "by_family_lastUsedAt";
const LEGACY_CHAT_IMAGES_INDEX_LAST_USED = "by_lastUsedAt";

function cloneValue<T>(value: T): T {
  if (value === null || typeof value !== "object") return value;
  if (isBlobLike(value)) return value;
  if (value instanceof ArrayBuffer) return value.slice(0) as T;
  if (ArrayBuffer.isView(value)) {
    const Ctor = value.constructor as new (buf: ArrayBufferLike) => T;
    return new Ctor(value.buffer.slice(value.byteOffset, value.byteOffset + value.byteLength));
  }
  if (Array.isArray(value)) return value.map((item) => cloneValue(item)) as unknown as T;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) out[k] = cloneValue(v);
  return out as T;
}

function normalizeLedger(raw: unknown, ts: number): VideoCacheLedgerRecord {
  if (!isPlainObject(raw)) return createEmptyLedger(ts);
  const subtitleBytes = Math.max(0, Number(raw.subtitleBytes) || 0);
  const artifactBytes = Math.max(0, Number(raw.artifactBytes) || 0);
  return {
    key: VIDEO_CACHE_LEDGER_META_KEY,
    totalBytes: Math.max(0, Number(raw.totalBytes) || subtitleBytes + artifactBytes),
    subtitleBytes,
    artifactBytes,
    pageCount: Math.max(0, Number(raw.pageCount) || 0),
    artifactCount: Math.max(0, Number(raw.artifactCount) || 0),
    updatedAt: Number(raw.updatedAt) || ts
  };
}

function applyLedgerDelta(
  ledger: VideoCacheLedgerRecord,
  delta: { subtitleBytes?: number; artifactBytes?: number; pageCount?: number; artifactCount?: number },
  ts: number
): VideoCacheLedgerRecord {
  const subtitleBytes = Math.max(0, ledger.subtitleBytes + (delta.subtitleBytes ?? 0));
  const artifactBytes = Math.max(0, ledger.artifactBytes + (delta.artifactBytes ?? 0));
  return {
    key: VIDEO_CACHE_LEDGER_META_KEY,
    totalBytes: subtitleBytes + artifactBytes,
    subtitleBytes,
    artifactBytes,
    pageCount: Math.max(0, ledger.pageCount + (delta.pageCount ?? 0)),
    artifactCount: Math.max(0, ledger.artifactCount + (delta.artifactCount ?? 0)),
    updatedAt: ts
  };
}

type AttachmentDelta = [number, number, number, number];

function inferChatAttachmentKind(record: { id?: unknown; kind?: unknown }): ChatAttachmentKind {
  return record.kind === "text" || record.kind === "image"
    ? record.kind
    : String(record.id || "").trim().startsWith("txt_")
      ? "text"
      : "image";
}

function buildChatAttachmentsLedger(d: AttachmentDelta, ts: number): ChatAttachmentsLedgerRecord {
  const ib = Math.max(0, d[0]);
  const tb = Math.max(0, d[1]);
  const ic = Math.max(0, Math.floor(d[2]));
  const tc = Math.max(0, Math.floor(d[3]));
  return {
    key: CHAT_ATTACHMENTS_LEDGER_META_KEY,
    totalBytes: ib + tb,
    imageBytes: ib,
    textBytes: tb,
    totalCount: ic + tc,
    imageCount: ic,
    textCount: tc,
    updatedAt: ts
  };
}

function normalizeChatAttachmentsLedger(raw: unknown, ts: number): ChatAttachmentsLedgerRecord | null {
  if (!isPlainObject(raw) || raw.key !== CHAT_ATTACHMENTS_LEDGER_META_KEY) return null;
  return buildChatAttachmentsLedger(
    [Number(raw.imageBytes) || 0, Number(raw.textBytes) || 0, Number(raw.imageCount) || 0, Number(raw.textCount) || 0],
    Number(raw.updatedAt) || ts
  );
}

function normalizePageHeader(raw: unknown): SubtitlePageHeaderRecord | null {
  if (!isPlainObject(raw)) return null;
  const bvid = String(raw.bvid || "").trim();
  const cid = String(raw.cid || "").trim();
  const id = String(raw.id || buildSubtitlePageId(bvid, cid)).trim();
  if (!id || !bvid || !cid) return null;
  const trackIndex: Record<string, number> = {};
  if (isPlainObject(raw.trackIndex)) {
    for (const [k, v] of Object.entries(raw.trackIndex)) {
      const n = Number(v);
      if (k && Number.isFinite(n) && n >= 0) trackIndex[k] = n;
    }
  }
  const title = typeof raw.title === "string" ? raw.title.trim().slice(0, 500) : "";
  const coverUrl = typeof raw.coverUrl === "string" ? raw.coverUrl.trim().slice(0, 2048) : "";
  const header: SubtitlePageHeaderRecord = {
    id,
    bvid,
    cid,
    ...(typeof raw.preferredTrackId === "string" && raw.preferredTrackId ? { preferredTrackId: raw.preferredTrackId } : {}),
    ...(title ? { title } : {}),
    ...(coverUrl ? { coverUrl } : {}),
    trackIndex,
    estimatedBytes: Math.max(0, Number(raw.estimatedBytes) || 0),
    createdAt: Number(raw.createdAt) || 0,
    updatedAt: Number(raw.updatedAt) || 0,
    lastUsed: Number(raw.lastUsed) || 0
  };
  if (header.estimatedBytes <= 0) header.estimatedBytes = estimatePageHeaderBytes(header);
  return header;
}

const PAGE_STORES = [SUBTITLE_IDB_STORE, USER_SUBTITLE_PAGES_IDB_STORE];
const TRACK_STORES = [SUBTITLE_TRACKS_IDB_STORE, USER_SUBTITLE_TRACKS_IDB_STORE];
const VIDEO_CACHE_STORES = [SUBTITLE_IDB_STORE, SUBTITLE_TRACKS_IDB_STORE, AI_ARTIFACTS_IDB_STORE, STORE_META_IDB_STORE];

function mergePageHeaders(
  cached: SubtitlePageHeaderRecord,
  saved: SubtitlePageHeaderRecord
): SubtitlePageHeaderRecord {
  return {
    ...cached,
    ...saved,
    trackIndex: { ...cached.trackIndex, ...saved.trackIndex },
    createdAt: Math.min(cached.createdAt, saved.createdAt),
    lastUsed: Math.max(cached.lastUsed, saved.lastUsed),
    updatedAt: Math.max(cached.updatedAt, saved.updatedAt),
    estimatedBytes: cached.estimatedBytes + saved.estimatedBytes
  };
}

function replacedLocalRows(header: SubtitlePageHeaderRecord, row: SubtitleTrackRow): string[] {
  if (row.tier !== "raw" || !isLocalSubtitleOrigin(row.data.kind)) return [];
  let trackPrefix = localTrackPrefix(row.data.kind);
  let sourcePrefix = localSourcePrefix(row.data.kind);
  if (row.data.kind === "manual") {
    const lineage = row.key.slice(sourcePrefix.length);
    const sep = lineage.lastIndexOf("-");
    if (sep > 0) {
      const lineagePrefix = lineage.slice(0, sep + 1);
      trackPrefix += lineagePrefix;
      sourcePrefix += lineagePrefix;
    }
  }
  if (header.preferredTrackId?.startsWith(trackPrefix)) {
    header.preferredTrackId = trackPrefix + row.key.slice(sourcePrefix.length);
  }
  const raw = buildSubtitleTrackId(header.id, "raw", sourcePrefix);
  const segmented = buildSubtitleTrackId(header.id, "segmented", sourcePrefix);
  const translated = buildSubtitleTrackId(header.id, "translated", sourcePrefix);
  const keepSegmented = buildSubtitleTrackId(header.id, "segmented", row.key + ":");
  const keepTranslated = buildSubtitleTrackId(header.id, "translated", row.key + "->");
  return Object.keys(header.trackIndex).filter((id) =>
    (id.startsWith(raw) && id !== row.trackId) ||
    (id.startsWith(segmented) && !id.startsWith(keepSegmented)) ||
    (id.startsWith(translated) && !id.startsWith(keepTranslated))
  );
}

function hasStaleLocalSource(header: SubtitlePageHeaderRecord, saved: SubtitlePageHeaderRecord | null, row: SubtitleTrackRow): boolean {
  if (row.tier === "raw") return false;
  const source = row.tier === "translated" ? row.data.sourceTrackKey : row.data.trackKey;
  const id = buildSubtitleTrackId(header.id, "raw", source);
  return LOCAL_SUBTITLE_ORIGINS.some(origin => source.startsWith(localSourcePrefix(origin))) &&
    !(id in header.trackIndex) && !saved?.trackIndex[id];
}

function isSubtitleTrackStorageKind(value: unknown): value is SubtitleTrackStorageKind {
  return value === "manual-cc" || value === "bili-ai" || value === "youtube-auto" || value === "asr" || isLocalSubtitleOrigin(value);
}

function isRawSubtitleTrackRecord(value: unknown): value is RawSubtitleTrackRecord {
  if (!isPlainObject(value)) return false;
  if (typeof value.trackKey !== "string" || !Array.isArray(value.items) || !isFiniteNumber(value.updatedAt)) {
    return false;
  }
  if (value.lang !== undefined && typeof value.lang !== "string") return false;
  if (value.kind !== undefined && !isSubtitleTrackStorageKind(value.kind)) return false;
  return true;
}

function isSegmentedSubtitleTrackRecord(value: unknown): value is SegmentedSubtitleTrackRecord {
  if (!isPlainObject(value)) return false;
  return (
    typeof value.key === "string" &&
    typeof value.trackKey === "string" &&
    typeof value.segmentationSig === "string" &&
    Array.isArray(value.items) &&
    isFiniteNumber(value.updatedAt)
  );
}

function isTranslatedSubtitleTrackRecord(value: unknown): value is TranslatedSubtitleTrackRecord {
  if (!isPlainObject(value)) return false;
  if (
    typeof value.key !== "string" ||
    typeof value.sourceTrackKey !== "string" ||
    typeof value.targetLang !== "string" ||
    typeof value.translationSig !== "string" ||
    !Array.isArray(value.items) ||
    !isFiniteNumber(value.updatedAt)
  ) {
    return false;
  }
  if (value.mode !== undefined && value.mode !== "boundary-v3" && value.mode !== "cc-json") {
    return false;
  }
  return true;
}

function isSubtitleTrackRow(value: unknown): value is SubtitleTrackRow {
  if (!isPlainObject(value)) return false;
  if (
    typeof value.trackId !== "string" ||
    typeof value.pageId !== "string" ||
    typeof value.key !== "string" ||
    !isFiniteNumber(value.estimatedBytes) ||
    !isFiniteNumber(value.updatedAt)
  ) {
    return false;
  }
  switch (value.tier) {
    case "raw":
      return isRawSubtitleTrackRecord(value.data);
    case "segmented":
      return isSegmentedSubtitleTrackRecord(value.data);
    case "translated":
      return isTranslatedSubtitleTrackRecord(value.data);
    default:
      return false;
  }
}

function isSubtitleTrackRowOfTier<T extends SubtitleTrackTier>(
  value: unknown,
  tier: T
): value is Extract<SubtitleTrackRow, { tier: T }> {
  return isSubtitleTrackRow(value) && value.tier === tier;
}

function buildMigratedTrackRow(
  pageId: string,
  tier: SubtitleTrackTier,
  key: string,
  trackVal: unknown,
  fallbackUpdatedAt: number
): SubtitleTrackRow | null {
  if (!isPlainObject(trackVal)) return null;
  const updatedAt = Number(trackVal.updatedAt) || fallbackUpdatedAt;
  const candidate = isFiniteNumber(trackVal.updatedAt) ? trackVal : { ...trackVal, updatedAt };
  const trackId = buildSubtitleTrackId(pageId, tier, key);
  switch (tier) {
    case "raw":
      return isRawSubtitleTrackRecord(candidate)
        ? { trackId, pageId, tier: "raw", key, data: candidate, estimatedBytes: 0, updatedAt }
        : null;
    case "segmented":
      return isSegmentedSubtitleTrackRecord(candidate)
        ? { trackId, pageId, tier: "segmented", key, data: candidate, estimatedBytes: 0, updatedAt }
        : null;
    case "translated":
      return isTranslatedSubtitleTrackRecord(candidate)
        ? { trackId, pageId, tier: "translated", key, data: candidate, estimatedBytes: 0, updatedAt }
        : null;
    default: {
      const _exhaustive: never = tier;
      return _exhaustive;
    }
  }
}

function assemblePageRecord(header: SubtitlePageHeaderRecord, tracks: readonly SubtitleTrackRow[]): SubtitlePageRecord {
  const rawTracks: Record<string, RawSubtitleTrackRecord> = {};
  const segmentedTracks: Record<string, SegmentedSubtitleTrackRecord> = {};
  const translatedTracks: Record<string, TranslatedSubtitleTrackRecord> = {};
  for (const row of tracks) {
    switch (row.tier) {
      case "raw":
        rawTracks[row.key] = row.data;
        break;
      case "segmented":
        segmentedTracks[row.key] = row.data;
        break;
      case "translated":
        translatedTracks[row.key] = row.data;
        break;
      default: {
        const _exhaustive: never = row;
        void _exhaustive;
      }
    }
  }
  return {
    id: header.id,
    bvid: header.bvid,
    cid: header.cid,
    ...(header.preferredTrackId ? { preferredTrackId: header.preferredTrackId } : {}),
    rawTracks,
    segmentedTracks,
    translatedTracks,
    estimatedBytes: header.estimatedBytes,
    createdAt: header.createdAt,
    updatedAt: header.updatedAt,
    lastUsed: header.lastUsed
  };
}

function normalizeAiArtifactRecord(raw: unknown): AiArtifactRecord | null {
  if (!isPlainObject(raw)) return null;
  const key = String(raw.key || "").trim();
  if (!key || raw.payload === undefined || raw.payload === null) return null;
  const parsed = parseAiArtifactKey(key);
  const family = isAiArtifactFamily(raw.family) ? raw.family : parsed?.family;
  const bvid = String(raw.bvid ?? parsed?.bvid ?? "").trim();
  const cid = String(raw.cid ?? parsed?.cid ?? "").trim();
  if (!family || !bvid) return null;
  const createdAt = Number.isFinite(Number(raw.createdAt)) ? Number(raw.createdAt) : 0;
  const updatedAt = Number.isFinite(Number(raw.updatedAt)) ? Number(raw.updatedAt) : createdAt;
  const lastUsedAt = Number.isFinite(Number(raw.lastUsedAt)) ? Number(raw.lastUsedAt) : updatedAt;
  const record: AiArtifactRecord = {
    key,
    family,
    bvid,
    cid,
    payload: raw.payload,
    estimatedBytes: Number(raw.estimatedBytes) || 0,
    createdAt,
    updatedAt,
    lastUsedAt
  };
  if (record.estimatedBytes <= 0) record.estimatedBytes = estimateAiArtifactRecordBytes(record);
  return record;
}

function normalizeStoredChatImage(raw: unknown): StoredChatImageRecord | null {
  if (!isPlainObject(raw)) return null;
  const id = typeof raw.id === "string" ? raw.id.trim() : "";
  const conversationId = typeof raw.conversationId === "string" ? raw.conversationId.trim() : "";
  const mime = typeof raw.mime === "string" ? raw.mime.trim() : "";
  if (!id || !conversationId || !mime) return null;
  let blob: Blob | null = null;
  if (isBlobLike(raw.blob) && raw.blob.size > 0) blob = raw.blob;
  else if (typeof raw.data === "string" && raw.data) blob = base64ToChatImageBlob(raw.data, mime);
  else if (typeof raw.dataUrl === "string" && raw.dataUrl) blob = base64ToChatImageBlob(raw.dataUrl, mime);
  if (!blob || blob.size === 0) return null;
  const createdAt = Number.isFinite(Number(raw.createdAt)) ? Number(raw.createdAt) : 0;
  const updatedAt = Number.isFinite(Number(raw.updatedAt)) ? Number(raw.updatedAt) : createdAt;
  const name = typeof raw.name === "string" && raw.name.trim() ? raw.name.trim() : undefined;
  const kind = raw.kind === "text" || raw.kind === "image" ? raw.kind : undefined;
  return {
    id,
    conversationId,
    bvid: typeof raw.bvid === "string" ? raw.bvid.trim() : "",
    mime,
    ...(name !== undefined ? { name } : {}),
    ...(kind !== undefined ? { kind } : {}),
    blob,
    byteLength: blob.size,
    createdAt,
    updatedAt
  };
}

function normalizeConversationSummaryAnchor(raw: unknown): ConversationSummaryAnchor | null {
  if (!isPlainObject(raw)) return null;
  const coveredMessageCount = isFiniteNumber(raw.coveredMessageCount)
    ? raw.coveredMessageCount
    : isFiniteNumber(raw.upToIndex)
      ? raw.upToIndex
      : null;
  if (coveredMessageCount === null) return null;
  return {
    coveredMessageCount,
    ...(typeof raw.text === "string" ? { text: raw.text } : {}),
    ...(typeof raw.summaryText === "string" ? { summaryText: raw.summaryText } : {}),
    ...(isFiniteNumber(raw.upToIndex) ? { upToIndex: raw.upToIndex } : {}),
    ...(isFiniteNumber(raw.updatedAt) ? { updatedAt: raw.updatedAt } : {}),
    ...(Array.isArray(raw.coveredMessageIds) && raw.coveredMessageIds.every((id) => typeof id === "string")
      ? { coveredMessageIds: [...raw.coveredMessageIds] }
      : {}),
    ...(typeof raw.boundaryHash === "string" ? { boundaryHash: raw.boundaryHash } : {})
  };
}

let cachedKnownConversationMetaKeys: ReadonlySet<string> | null = null;

function getKnownConversationMetaKeys(): ReadonlySet<string> {
  if (!cachedKnownConversationMetaKeys) {
    cachedKnownConversationMetaKeys = new Set(
      "id kind contextKey site bvid cid aid title contextTitle contextUrl isVideoContext contextRef createdAt updatedAt messageCount recordCount hasImages transcriptMode historyBytes".split(" ")
    );
  }
  return cachedKnownConversationMetaKeys;
}

function normalizeConversationMetaRecord(raw: unknown): ConversationMetaRecord | null {
  if (!isPlainObject(raw)) return null;
  const id = parseConversationId(raw.id);
  if (!id || (raw.kind !== "chat" && raw.kind !== "live-text-tool")) return null;
  const rest: Record<string, unknown> = {};
  const knownMetaKeys = getKnownConversationMetaKeys();
  for (const [k, v] of Object.entries(raw)) {
    if (!knownMetaKeys.has(k)) rest[k] = v;
  }
  const createdAt = isFiniteNumber(raw.createdAt) ? raw.createdAt : 0;
  const updatedAt = isFiniteNumber(raw.updatedAt) ? raw.updatedAt : createdAt;
  return {
    ...rest,
    id,
    kind: raw.kind,
    contextKey: typeof raw.contextKey === "string" ? raw.contextKey : "",
    ...(raw.site !== undefined ? { site: normalizeSiteId(raw.site) } : {}),
    ...(typeof raw.bvid === "string" ? { bvid: raw.bvid } : {}),
    ...(typeof raw.cid === "string" ? { cid: raw.cid } : {}),
    ...(typeof raw.aid === "string" ? { aid: raw.aid } : {}),
    title: typeof raw.title === "string" ? raw.title : "",
    contextTitle: typeof raw.contextTitle === "string" ? raw.contextTitle : "",
    contextUrl: typeof raw.contextUrl === "string" ? raw.contextUrl : "",
    isVideoContext: raw.isVideoContext !== false,
    contextRef: raw.contextRef ?? null,
    createdAt,
    updatedAt,
    messageCount: isFiniteNumber(raw.messageCount) ? raw.messageCount : 0,
    recordCount: isFiniteNumber(raw.recordCount) ? raw.recordCount : 0,
    hasImages: raw.hasImages === true,
    ...(raw.transcriptMode === "full" || raw.transcriptMode === "hybrid"
      ? { transcriptMode: raw.transcriptMode }
      : {})
  };
}

function normalizeConversationMessagesRecord(raw: unknown): ConversationMessagesRecord | null {
  if (!isPlainObject(raw)) return null;
  const id = parseConversationId(raw.id);
  if (!id || !isFiniteNumber(raw.updatedAt)) return null;
  if (raw.kind === "live-text-tool") {
    if (!Array.isArray(raw.records)) return null;
    return { id, kind: "live-text-tool", records: raw.records, updatedAt: raw.updatedAt };
  }
  if (raw.kind === "chat") {
    if (!Array.isArray(raw.messages)) return null;
    const summaryAnchor = normalizeConversationSummaryAnchor(raw.summaryAnchor);
    const danmakuDigest = compactDanmakuDigest(raw.danmakuDigest);
    return {
      id,
      kind: "chat",
      ...(typeof raw.segmentId === "string" && isSingleSegment(raw.segmentId) && { segmentId: raw.segmentId }),
      messages: isGeneralMainStreamId(id) ? restoreGeneralSegments(raw.messages) : raw.messages,
      ...(summaryAnchor ? { summaryAnchor } : {}),
      ...(danmakuDigest ? { danmakuDigest } : {}),
      updatedAt: raw.updatedAt
    };
  }
  return null;
}

async function hydrateChatImageRecord(stored: StoredChatImageRecord | null): Promise<ChatImageRecord | null> {
  if (!stored) return null;
  const data = await chatImageBlobToBase64(stored.blob);
  return data ? { ...stored, data, estimatedBytes: stored.byteLength } : null;
}

function measuredConversationMeta(meta: ConversationMetaRecord, body: ConversationMessagesRecord | null) {
  return { ...meta, historyBytes: estimateJsonBytes(meta) + (body ? estimateJsonBytes(body) : 0) };
}

function splitConversationRecord(
  raw: unknown
): { meta: ConversationMetaRecord; body: ConversationMessagesRecord } | null {
  if (!isPlainObject(raw)) return null;
  const src = cloneValue(raw);
  const id = parseConversationId(src.id);
  if (!id) return null;
  const createdAt = Number.isFinite(Number(src.createdAt)) ? Number(src.createdAt) : 0;
  const updatedAt = Number.isFinite(Number(src.updatedAt)) ? Number(src.updatedAt) : createdAt;
  const isLive = src.kind === "live-text-tool";
  const ref = isPlainObject(src.contextRef) ? src.contextRef : null;
  const rawMessages = Array.isArray(src.messages) ? src.messages : [];
  const rawRecords = Array.isArray(src.records) ? src.records : [];
  const hasImages =
    !isLive &&
    rawMessages.some(
      (msg) => isPlainObject(msg) && Array.isArray(msg.images) && msg.images.length > 0
    );

  const rest: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(src)) {
    if (k !== "messages" && k !== "records" && k !== "summaryAnchor" && k !== "danmakuDigest") rest[k] = v;
  }

  const pickStr = (a: unknown, b: unknown): string | undefined =>
    typeof a === "string" ? a : typeof b === "string" ? b : undefined;
  const bvid = pickStr(src.bvid, ref?.bvid);
  const cid = pickStr(src.cid, ref?.cid);
  const aid = pickStr(src.aid, ref?.aid);

  const meta: ConversationMetaRecord = {
    ...rest,
    id,
    kind: isLive ? "live-text-tool" : "chat",
    contextKey: typeof src.contextKey === "string" ? src.contextKey : "",
    ...(src.site !== undefined || ref?.site !== undefined ? { site: normalizeSiteId(src.site ?? ref?.site) } : {}),
    ...(bvid !== undefined ? { bvid } : {}),
    ...(cid !== undefined ? { cid } : {}),
    ...(aid !== undefined ? { aid } : {}),
    title: typeof src.title === "string" ? src.title : "",
    contextTitle: typeof src.contextTitle === "string" ? src.contextTitle : "",
    contextUrl: typeof src.contextUrl === "string" ? src.contextUrl : "",
    isVideoContext: src.isVideoContext !== false,
    contextRef: src.contextRef ?? null,
    createdAt,
    updatedAt,
    messageCount: isLive ? 0 : rawMessages.length,
    recordCount: isLive ? rawRecords.length : 0,
    hasImages,
    ...(src.transcriptMode === "full" || src.transcriptMode === "hybrid" ? { transcriptMode: src.transcriptMode } : {})
  };

  const summaryAnchor = isLive ? null : normalizeConversationSummaryAnchor(src.summaryAnchor);
  const danmakuDigest = isLive ? null : compactDanmakuDigest(src.danmakuDigest);
  const body: ConversationMessagesRecord = isLive
    ? { id, kind: "live-text-tool", records: rawRecords, updatedAt }
    : {
        id,
        kind: "chat",
        messages: isGeneralMainStreamId(id) ? restoreGeneralSegments(rawMessages) : rawMessages,
        ...(summaryAnchor ? { summaryAnchor } : {}),
        ...(danmakuDigest ? { danmakuDigest } : {}),
        updatedAt
      };
  return { meta, body };
}

function assembleConversationRecord(
  meta: ConversationMetaRecord,
  body: ConversationMessagesRecord | null
): PersistedConversationRecord {
  if (meta.kind === "live-text-tool" || body?.kind === "live-text-tool") {
    return {
      ...cloneValue(meta),
      kind: "live-text-tool",
      messages: [],
      records: body && body.kind === "live-text-tool" ? cloneValue(body.records) : []
    };
  }
  const out: PersistedConversationRecord = {
    ...cloneValue(meta),
    messages: body && body.kind === "chat" ? cloneValue(body.messages) : []
  };
  if (body && body.kind === "chat" && body.summaryAnchor !== undefined) {
    out.summaryAnchor = cloneValue(body.summaryAnchor);
  }
  if (body && body.kind === "chat" && body.danmakuDigest !== undefined) {
    out.danmakuDigest = cloneValue(body.danmakuDigest);
  }
  return out;
}

function sortByUpdatedDesc<T extends { id: string; updatedAt: number; createdAt?: number }>(list: T[]): T[] {
  return list.sort(
    (a, b) =>
      b.updatedAt - a.updatedAt ||
      (Number(b.createdAt) || 0) - (Number(a.createdAt) || 0) ||
      a.id.localeCompare(b.id)
  );
}

function compareEvictOrder(
  a: { lastUsed: number; createdAt: number; id: string },
  b: { lastUsed: number; createdAt: number; id: string }
): number {
  return a.lastUsed - b.lastUsed || a.createdAt - b.createdAt || a.id.localeCompare(b.id);
}

function isNoteHighlightRecordItem(value: unknown): value is NoteHighlightRecordItem {
  return (
    isPlainObject(value) &&
    typeof value.id === "string" &&
    typeof value.text === "string" &&
    (value.from === null || isFiniteNumber(value.from)) &&
    (value.source === "subtitle" || value.source === "overview") &&
    (value.subtitleIndex === undefined || isFiniteNumber(value.subtitleIndex)) &&
    isFiniteNumber(value.createdAt)
  );
}

function normalizeNoteHighlightBucket(raw: unknown): NoteHighlightBucketRecord | null {
  if (!isPlainObject(raw)) return null;
  const videoKey = parseVideoKey(raw.videoKey);
  if (!videoKey) return null;
  return {
    videoKey,
    site: inferStorageSite(videoKey, undefined, raw.site),
    bvid: typeof raw.bvid === "string" ? raw.bvid.trim() : "",
    updatedAt: Number.isFinite(Number(raw.updatedAt)) ? Number(raw.updatedAt) : 0,
    items: Array.isArray(raw.items) ? raw.items.filter(isNoteHighlightRecordItem).map(cloneValue) : []
  };
}

function normalizeNoteDraftRecord(raw: unknown): NoteDraftStoreRecord | null {
  if (!isPlainObject(raw)) return null;
  const draftKey = typeof raw.draftKey === "string" ? raw.draftKey.trim() : "";
  if (!draftKey || typeof raw.markdown !== "string") return null;
  const bvid = typeof raw.bvid === "string" ? raw.bvid.trim() : "";
  const cid = typeof raw.cid === "string" ? raw.cid.trim() : "";
  return {
    draftKey,
    site: inferStorageSite(bvid || draftKey, cid, raw.site),
    bvid,
    cid,
    contextKey: typeof raw.contextKey === "string" ? raw.contextKey.trim() : "",
    markdown: raw.markdown,
    updatedAt: Number.isFinite(Number(raw.updatedAt)) ? Number(raw.updatedAt) : 0
  };
}

type MemStoreState = SharedMemStoreState;
type MemDbState = SharedMemDbState;

function cmpKeys(a: unknown, b: unknown): number {
  if (a === b) return 0;
  if (typeof a === "number" && typeof b === "number") return a - b;
  if (typeof a === "string" && typeof b === "string") return a < b ? -1 : 1;
  if (Array.isArray(a) && Array.isArray(b)) {
    const n = Math.min(a.length, b.length);
    for (let i = 0; i < n; i += 1) {
      const c = cmpKeys(a[i], b[i]);
      if (c !== 0) return c;
    }
    return a.length - b.length;
  }
  const sa = String(a ?? "");
  const sb = String(b ?? "");
  return sa < sb ? -1 : sa > sb ? 1 : 0;
}

function matchKey(val: unknown, query: unknown): boolean {
  if (query === undefined || query === null) return true;
  if (typeof query === "object" && ("lower" in query || "upper" in query)) {
    const lower = "lower" in query ? query.lower : undefined;
    const upper = "upper" in query ? query.upper : undefined;
    const lowerOpen = "lowerOpen" in query && Boolean(query.lowerOpen);
    const upperOpen = "upperOpen" in query && Boolean(query.upperOpen);
    if (lower !== undefined) {
      const c = cmpKeys(val, lower);
      if (lowerOpen ? c <= 0 : c < 0) return false;
    }
    if (upper !== undefined) {
      const c = cmpKeys(val, upper);
      if (upperOpen ? c >= 0 : c > 0) return false;
    }
    return true;
  }
  return cmpKeys(val, query) === 0;
}

function createMemoryIdbFactory(shared: boolean): IDBFactory {
  const databases = shared ? getSharedMemoryDbs() : new Map<string, MemDbState>();

  const makeStore = (st: MemStoreState, enq: (fn: () => void) => void): IDBObjectStore => {
    const reqOf = <T>(exec: () => T): IDBRequest<T> => {
      const r: Record<string, unknown> = { result: undefined, error: null, onsuccess: null, onerror: null };
      enq(() => {
        try {
          r.result = exec();
          (r.onsuccess as ((e: Event) => void) | null)?.({} as Event);
        } catch (err) {
          r.error = err;
          (r.onerror as ((e: Event) => void) | null)?.({} as Event);
        }
      });
      return r as unknown as IDBRequest<T>;
    };
    const keyOf = (rec: Record<string, unknown>, kp: string | string[]) =>
      Array.isArray(kp) ? kp.map((k) => rec[k]) : rec[kp];
    const cursorOf = (kp: string | string[], query: unknown, keyOnly: boolean, direction?: IDBCursorDirection) => {
      const r: Record<string, unknown> = { result: null, error: null, onsuccess: null, onerror: null };
      const list = Array.from(st.records.entries())
        .map(([pk, rec]) => ({ pk, ik: keyOf(rec, kp) }))
        .filter((e) => matchKey(e.ik, query))
        .sort((a, b) => cmpKeys(a.ik, b.ik) || cmpKeys(a.pk, b.pk));
      if (direction === "prev") list.reverse();
      let i = 0;
      const step = () =>
        enq(() => {
          while (i < list.length) {
            const candidate = list[i];
            if (candidate && st.records.has(candidate.pk)) break;
            i += 1;
          }
          const e = list[i];
          if (!e) {
            r.result = null;
            (r.onsuccess as ((e: Event) => void) | null)?.({} as Event);
            return;
          }
          i += 1;
          const live = st.records.get(e.pk);
          if (!live) {
            step();
            return;
          }
          r.result = {
            key: e.ik,
            primaryKey: e.pk,
            ...(keyOnly ? {} : { value: cloneValue(live) }),
            continue: step,
            update: (v: Record<string, unknown>) =>
              reqOf(() => {
                const pk = String(v[st.keyPath]);
                st.records.set(pk, cloneValue(v));
                return pk;
              }),
            delete: () => reqOf(() => { st.records.delete(e.pk); })
          };
          (r.onsuccess as ((e: Event) => void) | null)?.({} as Event);
        });
      step();
      return r as unknown as IDBRequest<IDBCursorWithValue | null>;
    };

    return {
      indexNames: { contains: (n: string) => st.indexes.has(n) },
      createIndex: (n: string, kp: string | string[]) => { st.indexes.set(n, kp); return {} as IDBIndex; },
      deleteIndex: (n: string) => { st.indexes.delete(n); },
      index: (n: string) => {
        const kp = st.indexes.get(n);
        if (!kp) throw new Error(`Missing index ${n}`);
        return {
          openCursor: (q?: unknown, dir?: IDBCursorDirection) => cursorOf(kp, q, false, dir),
          openKeyCursor: (q?: unknown, dir?: IDBCursorDirection) => cursorOf(kp, q, true, dir)
        } as unknown as IDBIndex;
      },
      get: (k: IDBValidKey) => reqOf(() => { const h = st.records.get(String(k)); return h === undefined ? undefined : cloneValue(h); }),
      count: () => reqOf(() => st.records.size),
      put: (v: Record<string, unknown>) => reqOf(() => { const pk = String(v[st.keyPath]); st.records.set(pk, cloneValue(v)); return pk; }),
      delete: (k: IDBValidKey) => reqOf(() => { st.records.delete(String(k)); }),
      clear: () => reqOf(() => { st.records.clear(); }),
      openCursor: (q?: unknown, dir?: IDBCursorDirection) => cursorOf(st.keyPath, q, false, dir),
      openKeyCursor: (q?: unknown, dir?: IDBCursorDirection) => cursorOf(st.keyPath, q, true, dir)
    } as unknown as IDBObjectStore;
  };

  const makeTx = (dbState: MemDbState, onDone?: () => void): IDBTransaction => {
    let pending = 0;
    let finished = false;
    let oncompleteCb: ((e: Event) => void) | null = null;
    const maybeComplete = () => {
      if (finished || pending !== 0) return;
      if (onDone) {
        queueMicrotask(() => {
          if (!finished && pending === 0) {
            finished = true;
            onDone();
            oncompleteCb?.({} as Event);
          }
        });
      } else if (oncompleteCb) {
        finished = true;
        oncompleteCb({} as Event);
      }
    };
    const enq = (fn: () => void) => {
      pending += 1;
      queueMicrotask(() => {
        try { fn(); } finally { pending -= 1; maybeComplete(); }
      });
    };
    const tx: Record<string, unknown> = {
      error: null,
      get oncomplete() { return oncompleteCb; },
      set oncomplete(fn: ((e: Event) => void) | null) {
        oncompleteCb = fn;
        if (fn && !finished && pending === 0) {
          finished = true;
          fn({} as Event);
        }
      },
      onerror: null,
      onabort: null,
      objectStore: (name: string) => {
        const st = dbState.stores.get(name);
        if (!st) throw new Error(`Missing object store ${name}`);
        return makeStore(st, enq);
      }
    };
    if (onDone) maybeComplete();
    return tx as unknown as IDBTransaction;
  };

  return {
    open(name: string, requestedVersion = 1) {
      const existing = databases.get(name);
      const oldVersion = existing?.version ?? 0;
      const dbState: MemDbState = existing ?? { version: 0, stores: new Map() };
      if (!existing) {
        databases.set(name, dbState);
      }
      const req: Record<string, unknown> = { result: null, transaction: null, error: null, onupgradeneeded: null, onsuccess: null, onerror: null };
      let upgradeTx: IDBTransaction | null = null;
      const dbApi = {
        objectStoreNames: { contains: (s: string) => dbState.stores.has(s) },
        createObjectStore: (s: string, o?: { keyPath?: string }) => {
          const st: MemStoreState = { keyPath: o?.keyPath || "id", records: new Map(), indexes: new Map() };
          dbState.stores.set(s, st);
          return upgradeTx ? upgradeTx.objectStore(s) : makeStore(st, (f) => queueMicrotask(f));
        },
        deleteObjectStore: (s: string) => { dbState.stores.delete(s); },
        transaction: () => makeTx(dbState),
        close() {},
        onversionchange: null,
        onclose: null
      } as unknown as IDBDatabase;
      req.result = dbApi;
      queueMicrotask(() => {
        if (requestedVersion > oldVersion) {
          dbState.version = requestedVersion;
          upgradeTx = makeTx(dbState, () => {
            upgradeTx = null;
            req.transaction = null;
            (req.onsuccess as ((e: Event) => void) | null)?.({} as Event);
          });
          req.transaction = upgradeTx;
          (req.onupgradeneeded as ((e: IDBVersionChangeEvent) => void) | null)?.({ oldVersion, newVersion: requestedVersion } as IDBVersionChangeEvent);
        } else {
          (req.onsuccess as ((e: Event) => void) | null)?.({} as Event);
        }
      });
      return req as unknown as IDBOpenDBRequest;
    }
  } as unknown as IDBFactory;
}

async function readQuizProgress(tx: IDBTransaction, id: string): Promise<QuizProgress[]> {
  const row = await idbReq(tx.objectStore(QUIZ_PROGRESS_IDB_STORE).get(id));
  return row?.progress ?? [];
}

function writeQuizProgress(tx: IDBTransaction, id: string, progress: QuizProgress[]): void {
  const store = tx.objectStore(QUIZ_PROGRESS_IDB_STORE);
  if (progress.length) store.put({ id, progress });
  else store.delete(id);
}

async function putConversationRows(
  tx: IDBTransaction, meta: ConversationMetaRecord, body: ConversationMessagesRecord, clearAnchor = false
) {
  if (body.kind === "chat") {
    return replaceChatStream(tx, body, meta, clearAnchor);
  }
  tx.objectStore(CONVERSATION_META_IDB_STORE).put(measuredConversationMeta(meta, body));
  await idbReq(tx.objectStore(CONVERSATION_MESSAGES_IDB_STORE).put(body));
}

async function readGeneralAnchor(tx: IDBTransaction, segmentId: string): Promise<ConversationSummaryAnchor | null> {
  const row = await idbReq(tx.objectStore(GENERAL_SEGMENT_ANCHORS_IDB_STORE).get(segmentId));
  return normalizeConversationSummaryAnchor(row?.anchor);
}

function generalIndexStore(tx: IDBTransaction): GeneralIndexStore {
  const store = tx.objectStore(GENERAL_SEARCH_INDEX_IDB_STORE);
  return {
    async read(keys) {
      const entries: Record<string, string> = Object.create(null);
      await Promise.all(keys.map(async key => {
        const row = await idbReq(store.get(key));
        if (typeof row?.value === "string") entries[key] = row.value;
      }));
      return entries;
    },
    async write(changes) {
      for (const [key, value] of Object.entries(changes)) {
        if (value === null) store.delete(key);
        else store.put({ key, value });
      }
    }
  };
}

function idbTxDone(tx: IDBTransaction): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error ?? new Error("IndexedDB transaction failed"));
    tx.onabort = () => reject(tx.error ?? new Error("IndexedDB transaction aborted"));
  });
}

function openTx(db: IDBDatabase, stores: string | string[], mode: IDBTransactionMode, relaxed = false): IDBTransaction {
  if (relaxed && mode === "readwrite") {
    try {
      return db.transaction(stores, mode, { durability: "relaxed" });
    } catch {
      return db.transaction(stores, mode);
    }
  }
  return db.transaction(stores, mode);
}

function createCursorStepper<T>(source: IDBObjectStore | IDBIndex) {
  const req = source.openCursor();
  let ready = false;
  let done = false;
  let current: IDBCursorWithValue | null = null;
  let failed: unknown = null;
  let waiter: { resolve: (v: T | null) => void; reject: (e: unknown) => void } | null = null;
  req.onsuccess = () => {
    current = req.result;
    ready = true;
    if (!current) done = true;
    if (waiter) {
      const w = waiter;
      waiter = null;
      w.resolve(current ? (current.value as T) : null);
    }
  };
  req.onerror = () => {
    failed = req.error ?? new Error("IndexedDB cursor failed");
    done = true;
    if (waiter) {
      const w = waiter;
      waiter = null;
      w.reject(failed);
    }
  };
  return {
    peek(): Promise<T | null> {
      if (failed) return Promise.reject(failed);
      if (ready) return Promise.resolve(current ? (current.value as T) : null);
      return new Promise<T | null>((resolve, reject) => { waiter = { resolve, reject }; });
    },
    advance(): void {
      if (done || !current) return;
      ready = false;
      current.continue();
    }
  };
}

const IDB_STORE_SCHEMAS: ReadonlyArray<readonly [string, string, ReadonlyArray<readonly [string, string | string[]]>]> = [
  [SUBTITLE_IDB_STORE, "id", [[SUBTITLE_IDB_LAST_USED_INDEX, "lastUsed"], [SUBTITLE_IDB_BVID_INDEX, "bvid"]]],
  [USER_SUBTITLE_PAGES_IDB_STORE, "id", []],
  [USER_SUBTITLE_TRACKS_IDB_STORE, "trackId", [[SUBTITLE_TRACKS_INDEX_PAGE_ID, "pageId"]]],
  [SUBTITLE_TRACKS_IDB_STORE, "trackId", [[SUBTITLE_TRACKS_INDEX_PAGE_ID, "pageId"]]],
  [AI_ARTIFACTS_IDB_STORE, "key", [[AI_ARTIFACTS_INDEX_FAMILY_BVID, ["family", "bvid"]], [AI_ARTIFACTS_INDEX_BVID, "bvid"], [AI_ARTIFACTS_INDEX_LAST_USED, "lastUsedAt"]]],
  [CHAT_IMAGES_IDB_STORE, "id", [[CHAT_IMAGES_INDEX_CONVERSATION_ID, "conversationId"], [CHAT_IMAGES_INDEX_BVID, "bvid"]]],
  [CONVERSATION_META_IDB_STORE, "id", [[CONVERSATION_META_INDEX_UPDATED_AT, "updatedAt"], [CONVERSATION_META_INDEX_CONTEXT_KEY, "contextKey"]]],
  [CONVERSATION_MESSAGES_IDB_STORE, "id", []],
  [GENERAL_MESSAGES_IDB_STORE, "id", [
    [GENERAL_SEQUENCE_INDEX, "seq"], [GENERAL_SEGMENT_INDEX, ["segmentId", "seq"]], [GENERAL_SCOPE_INDEX, ["scope", "seq"]]
  ]],
  [GENERAL_SEGMENTS_IDB_STORE, "segmentId", []],
  [GENERAL_REF_COUNTS_IDB_STORE, "id", []],
  [GENERAL_PENDING_IDB_STORE, "id", [[GENERAL_SEQUENCE_INDEX, "seq"]]],
  [GENERAL_SEGMENT_ANCHORS_IDB_STORE, "segmentId", []],
  [GENERAL_SEARCH_INDEX_IDB_STORE, "key", []],
  [QUIZ_PROGRESS_IDB_STORE, "id", []],
  [NOTE_HIGHLIGHTS_IDB_STORE, "videoKey", [[NOTE_HIGHLIGHTS_INDEX_UPDATED_AT, "updatedAt"]]],
  [NOTE_DRAFTS_IDB_STORE, "draftKey", [[NOTE_DRAFTS_INDEX_UPDATED_AT, "updatedAt"], [NOTE_DRAFTS_INDEX_BVID, "bvid"]]],
  [STORE_META_IDB_STORE, "key", []]
];

function migrateUserAssets(tx: IDBTransaction, ts: number): void {
  const meta = tx.objectStore(STORE_META_IDB_STORE);
  const tracks = tx.objectStore(SUBTITLE_TRACKS_IDB_STORE);
  const userTracks = tx.objectStore(USER_SUBTITLE_TRACKS_IDB_STORE);
  const userPages = tx.objectStore(USER_SUBTITLE_PAGES_IDB_STORE);
  const artifacts = tx.objectStore(AI_ARTIFACTS_IDB_STORE);
  const drafts = tx.objectStore(NOTE_DRAFTS_IDB_STORE);
  const ledgerReq = meta.get(VIDEO_CACHE_LEDGER_META_KEY);
  ledgerReq.onsuccess = () => {
    const ledger = normalizeLedger(ledgerReq.result, ts);
    const delta = { subtitleBytes: 0, pageCount: 0, artifactBytes: 0, artifactCount: 0 };
    const pages = tx.objectStore(SUBTITLE_IDB_STORE).openCursor();
    pages.onsuccess = () => {
      const cursor = pages.result;
      if (!cursor) {
        moveLegacyDrafts();
        return;
      }
      const page = normalizePageHeader(cursor.value);
      if (!page) return cursor.continue();
      const prefixes = LOCAL_SUBTITLE_ORIGINS.map(kind => buildSubtitleTrackId(page.id, "raw", localSourcePrefix(kind)));
      const ids = Object.keys(page.trackIndex).filter(id => prefixes.some(prefix => id.startsWith(prefix)));
      if (!ids.length) return cursor.continue();
      const userPage: SubtitlePageHeaderRecord = { ...page, trackIndex: {} };
      let pending = ids.length;
      for (const id of ids) {
        const request = tracks.get(id);
        request.onsuccess = () => {
          const row = request.result;
          if (isSubtitleTrackRowOfTier(row, "raw") && isLocalSubtitleOrigin(row.data.kind)) {
            userTracks.put(row);
            tracks.delete(id);
            userPage.trackIndex[id] = row.estimatedBytes;
            delete page.trackIndex[id];
          }
          if (--pending) return;
          if (Object.keys(userPage.trackIndex).length) {
            userPage.estimatedBytes = estimatePageHeaderBytes(userPage);
            userPages.put(userPage);
            delta.subtitleBytes -= page.estimatedBytes;
            if (Object.keys(page.trackIndex).length) {
              page.estimatedBytes = estimatePageHeaderBytes(page);
              delta.subtitleBytes += page.estimatedBytes;
              cursor.update(page);
            } else {
              delta.pageCount--;
              cursor.delete();
            }
          }
          cursor.continue();
        };
      }
    };

    function moveLegacyDrafts(): void {
      const keys = artifacts.openKeyCursor();
      keys.onsuccess = () => {
        const cursor = keys.result;
        if (!cursor) {
          meta.put(applyLedgerDelta(ledger, delta, ts));
          return;
        }
        if (!String(cursor.key).endsWith("_" + VIDEO_NOTE_DRAFT_SUFFIX)) return cursor.continue();
        const request = artifacts.get(cursor.primaryKey);
        request.onsuccess = () => {
          const rec = normalizeAiArtifactRecord(request.result);
          if (!rec || !isPlainObject(rec.payload) || rec.payload.kind !== "video-note-draft") return cursor.continue();
          const draft = normalizeNoteDraftRecord({
            ...rec.payload, draftKey: buildSubtitlePageId(rec.bvid, rec.cid), bvid: rec.bvid, cid: rec.cid
          });
          if (!draft) return cursor.continue();
          const existing = drafts.get(draft.draftKey);
          existing.onsuccess = () => {
            if (!existing.result) drafts.put(draft);
            artifacts.delete(cursor.primaryKey);
            delta.artifactCount--;
            delta.artifactBytes -= rec.estimatedBytes;
            cursor.continue();
          };
        };
      };
    }
  };
}

function migrateSchemaOnUpgrade(db: IDBDatabase, tx: IDBTransaction, oldVersion: number): void {
  const stores = new Map<string, IDBObjectStore>();
  for (const [name, keyPath, indexes] of IDB_STORE_SCHEMAS) {
    const store = db.objectStoreNames.contains(name)
      ? tx.objectStore(name)
      : db.createObjectStore(name, { keyPath });
    for (const [idxName, idxPath] of indexes) {
      if (!store.indexNames.contains(idxName)) store.createIndex(idxName, idxPath, { unique: false });
    }
    stores.set(name, store);
  }

  const requireStore = (name: string): IDBObjectStore => {
    const store = stores.get(name);
    if (!store) throw new Error(`Missing object store ${name}`);
    return store;
  };

  const metaStore = requireStore(STORE_META_IDB_STORE);
  const nowTs = Date.now();
  if (oldVersion === 0) {
    metaStore.put(createEmptyLedger(nowTs));
    return;
  }
  let lastSeq = 0;
  if (oldVersion >= 4) {
    const migrateChats = () => {
      const meta = requireStore(CONVERSATION_META_IDB_STORE);
      const req = requireStore(CONVERSATION_MESSAGES_IDB_STORE).openCursor();
      req.onsuccess = () => {
        const cursor = req.result;
        if (!cursor) return;
        const raw = cursor.value;
        if (raw.totals || raw.kind === "live-text-tool") { cursor.continue(); return; }
        const header = meta.get(cursor.primaryKey);
        header.onsuccess = () => {
          if (cursor.primaryKey === GENERAL_MAIN_STREAM_ID || header.result?.kind === "chat") {
            const body = normalizeConversationMessagesRecord(raw);
            if (body?.kind !== "chat") { tx.abort(); return; }
            if (body.id === GENERAL_MAIN_STREAM_ID) requireStore(GENERAL_SEARCH_INDEX_IDB_STORE).clear();
            lastSeq = writeChatRows(tx, body, header.result, lastSeq, []);
          }
          cursor.continue();
        };
      };
    };
    if (oldVersion < 9) migrateChats();
    else {
      const rows = requireStore(GENERAL_MESSAGES_IDB_STORE).openCursor();
      rows.onsuccess = () => {
        const cursor = rows.result;
        if (!cursor) { migrateChats(); return; }
        lastSeq = Math.max(lastSeq, cursor.value.seq);
        cursor.update({ ...cursor.value, scope: GENERAL_MAIN_STREAM_ID });
        cursor.continue();
      };
    }
  }
  if (oldVersion >= 6) return;
  if (oldVersion >= 4) {
    migrateUserAssets(tx, nowTs);
    return;
  }

  const aiStore = requireStore(AI_ARTIFACTS_IDB_STORE);
  if (aiStore.indexNames.contains(LEGACY_AI_ARTIFACTS_INDEX_FAMILY_LAST_USED) && typeof aiStore.deleteIndex === "function") {
    aiStore.deleteIndex(LEGACY_AI_ARTIFACTS_INDEX_FAMILY_LAST_USED);
  }
  const chatImgStore = requireStore(CHAT_IMAGES_IDB_STORE);
  if (chatImgStore.indexNames.contains(LEGACY_CHAT_IMAGES_INDEX_LAST_USED) && typeof chatImgStore.deleteIndex === "function") {
    chatImgStore.deleteIndex(LEGACY_CHAT_IMAGES_INDEX_LAST_USED);
  }

  let subtitleBytes = 0;
  let pageCount = 0;
  let artifactBytes = 0;
  let artifactCount = 0;
  let pendingScans = 2;
  const finishLedgerScan = (): void => {
    pendingScans -= 1;
    if (pendingScans === 0) {
      metaStore.put({
        key: VIDEO_CACHE_LEDGER_META_KEY,
        totalBytes: subtitleBytes + artifactBytes,
        subtitleBytes,
        artifactBytes,
        pageCount,
        artifactCount,
        updatedAt: nowTs
      });
      migrateUserAssets(tx, nowTs);
    }
  };

  const pagesStore = requireStore(SUBTITLE_IDB_STORE);
  const tracksStore = requireStore(SUBTITLE_TRACKS_IDB_STORE);
  const pageReq = pagesStore.openCursor();
  pageReq.onsuccess = () => {
    const cursor = pageReq.result;
    if (!cursor) { finishLedgerScan(); return; }
    const raw = isPlainObject(cursor.value) ? cursor.value : null;
    const bvid = String(raw?.bvid || "").trim();
    const cid = String(raw?.cid || "").trim();
    const pageId = String(raw?.id || buildSubtitlePageId(bvid, cid)).trim();
    if (raw && pageId && bvid && cid) {
      const trackIndex: Record<string, number> = {};
      const fallbackUpdatedAt = Number(raw.updatedAt) || nowTs;
      for (const [tier, mapVal] of [
        ["raw", raw.rawTracks],
        ["segmented", raw.segmentedTracks],
        ["translated", raw.translatedTracks]
      ] as const) {
        if (!isPlainObject(mapVal)) continue;
        for (const [k, trackVal] of Object.entries(mapVal)) {
          if (!k) continue;
          const row = buildMigratedTrackRow(pageId, tier, k, trackVal, fallbackUpdatedAt);
          if (!row) continue;
          row.estimatedBytes = estimateRecordBytes(row);
          tracksStore.put(row);
          trackIndex[row.trackId] = row.estimatedBytes;
        }
      }
      const header: SubtitlePageHeaderRecord = {
        id: pageId,
        bvid,
        cid,
        trackIndex,
        estimatedBytes: 0,
        createdAt: Number(raw.createdAt) || nowTs,
        updatedAt: Number(raw.updatedAt) || nowTs,
        lastUsed: Number(raw.lastUsed) || nowTs
      };
      header.estimatedBytes =
        Object.keys(trackIndex).length > 0
          ? estimatePageHeaderBytes(header)
          : Math.max(Number(raw.estimatedBytes) || 0, estimatePageHeaderBytes(header));
      cursor.update(header);
      subtitleBytes += header.estimatedBytes;
      pageCount += 1;
    }
    cursor.continue();
  };
  pageReq.onerror = () => finishLedgerScan();

  const artReq = aiStore.openCursor();
  artReq.onsuccess = () => {
    const cursor = artReq.result;
    if (!cursor) { finishLedgerScan(); return; }
    const norm = normalizeAiArtifactRecord(cursor.value);
    if (norm) {
      artifactBytes += norm.estimatedBytes;
      artifactCount += 1;
    }
    cursor.continue();
  };
  artReq.onerror = () => finishLedgerScan();

  const imgReq = chatImgStore.openCursor();
  imgReq.onsuccess = () => {
    const cursor = imgReq.result;
    if (!cursor) return;
    const norm = normalizeStoredChatImage(cursor.value);
    if (norm) cursor.update(norm);
    cursor.continue();
  };

  if (db.objectStoreNames.contains(LEGACY_CONVERSATIONS_IDB_STORE)) {
    const convReq = tx.objectStore(LEGACY_CONVERSATIONS_IDB_STORE).openCursor();
    convReq.onsuccess = () => {
      const cursor = convReq.result;
      if (!cursor) { db.deleteObjectStore(LEGACY_CONVERSATIONS_IDB_STORE); return; }
      const split = splitConversationRecord(cursor.value);
      if (split?.body.kind === "chat") {
        lastSeq = writeChatRows(tx, split.body, split.meta, lastSeq, []);
      } else if (split) {
        requireStore(CONVERSATION_META_IDB_STORE).put(measuredConversationMeta(split.meta, split.body));
        requireStore(CONVERSATION_MESSAGES_IDB_STORE).put(split.body);
      }
      cursor.continue();
    };
  }
}

function isWebPageOriginContext(): boolean {
  if (typeof window === "undefined") return false;
  const protocol = String(window.location?.protocol || "").toLowerCase();
  return protocol === "http:" || protocol === "https:";
}

function resolveIdbFactory(options: SubtitleIdbStoreOptions): IDBFactory {
  if (options.indexedDB !== undefined) {
    if (options.indexedDB && typeof options.indexedDB.open === "function") return options.indexedDB;
    return createMemoryIdbFactory(options.useSharedMemoryBacking === true);
  }
  if (isWebPageOriginContext()) return createMemoryIdbFactory(options.useSharedMemoryBacking === true);
  const idb = typeof globalThis !== "undefined" ? globalThis.indexedDB ?? null : null;
  if (idb && typeof idb.open === "function") return idb;
  return createMemoryIdbFactory(options.useSharedMemoryBacking === true);
}

export function createSubtitleIdbStore(options: SubtitleIdbStoreOptions = {}): SubtitleIdbStore {
  const maxEntries = options.maxEntries !== undefined ? Math.max(1, Math.floor(options.maxEntries)) : Number.POSITIVE_INFINITY;
  const initialMaxBytes = Math.max(1, Math.floor(options.maxBytes ?? DEFAULT_SUBTITLE_CACHE_MAX_BYTES));
  let currentMaxBytes = initialMaxBytes;
  const now = options.now ?? (() => Date.now());
  const idbFactory = typeof __BILISCRIPT_TARGET__ === "undefined"
    ? resolveIdbFactory(options)
    : isWebPageOriginContext() ? null : globalThis.indexedDB;
  const dbName = options.dbName || SUBTITLE_IDB_NAME;
  const explicitKeepVideosMap: Partial<Record<AiArtifactFamily, number>> | null = options.aiArtifactKeepVideos
    ? { ...options.aiArtifactKeepVideos }
    : null;
  let writeInterceptor: SubtitleStoreWriteInterceptor | null = null;
  let opQueue: Promise<unknown> = Promise.resolve();
  let dbPromise: Promise<IDBDatabase> | null = null;

  const cleanIdList = (ids: unknown): string[] =>
    Array.from(new Set((Array.isArray(ids) ? ids : []).map((id) => String(id || "").trim()).filter(Boolean)));
  const posTs = (value: unknown, fallback: number): number => {
    const n = Number(value);
    return Number.isFinite(n) && n > 0 ? n : fallback;
  };
  const toErr = (err: unknown): Error => (err instanceof Error ? err : new Error(String(err)));

  function enqueue<T>(task: () => Promise<T>): Promise<T> {
    const next = opQueue.then(task, task);
    opQueue = next.then(() => undefined, () => undefined);
    return next;
  }

  function openDb(): Promise<IDBDatabase> {
    if (!idbFactory) return Promise.reject(new Error("无法使用扩展本地数据库，请检查浏览器存储设置。"));
    if (dbPromise) return dbPromise;
    dbPromise = new Promise<IDBDatabase>((resolve, reject) => {
      const req = idbFactory.open(dbName, SUBTITLE_IDB_VERSION);
      req.onupgradeneeded = (ev) => {
        const oldVersion = Number(ev?.oldVersion) || 0;
        const upgradeTx = req.transaction;
        if (oldVersion < SUBTITLE_IDB_VERSION && upgradeTx) {
          migrateSchemaOnUpgrade(req.result, upgradeTx, oldVersion);
        }
      };
      req.onsuccess = () => {
        const db = req.result;
        db.onversionchange = () => { db.close(); dbPromise = null; };
        db.onclose = () => { dbPromise = null; };
        resolve(db);
      };
      req.onerror = () => {
        dbPromise = null;
        reject(req.error ?? new Error("Failed to open IndexedDB"));
      };
    });
    return dbPromise;
  }

  async function withTx<T>(
    stores: string | string[],
    mode: IDBTransactionMode,
    run: (tx: IDBTransaction) => Promise<T>,
    relaxed = false
  ): Promise<T> {
    const db = await openDb();
    const tx = openTx(db, stores, mode, relaxed);
    try {
      const result = await run(tx);
      await idbTxDone(tx);
      return result;
    } catch (error) {
      try { tx.abort?.(); } catch { throw error; }
      throw error;
    }
  }

  async function collectCursor<T>(
    source: IDBObjectStore | IDBIndex,
    query: IDBValidKey | IDBKeyRange | null | undefined,
    map: (val: unknown) => T | null
  ): Promise<T[]> {
    const out: T[] = [];
    await walkCursor(source, query, (c) => {
      const item = map(c.value);
      if (item !== null) out.push(item);
    });
    return out;
  }

  async function listPageHeadersInTx(tx: IDBTransaction): Promise<SubtitlePageHeaderRecord[]> {
    const pages = new Map<string, SubtitlePageHeaderRecord>();
    for (const name of PAGE_STORES) {
      await walkCursor(tx.objectStore(name), undefined, ({ value }) => {
        const header = normalizePageHeader(value);
        if (!header) return;
        const cached = pages.get(header.id);
        pages.set(header.id, cached ? mergePageHeaders(cached, header) : header);
      });
    }
    return Array.from(pages.values());
  }

  async function deletePageTracksInTx(tracksStore: IDBObjectStore, pageId: string): Promise<void> {
    const keys: IDBValidKey[] = [];
    await walkKeyCursor(tracksStore.index(SUBTITLE_TRACKS_INDEX_PAGE_ID), pageId, (pk) => { keys.push(pk); });
    for (const pk of keys) tracksStore.delete(pk);
  }

  async function readLedgerInTx(metaStore: IDBObjectStore, ts: number): Promise<VideoCacheLedgerRecord> {
    return normalizeLedger(await idbReq(metaStore.get(VIDEO_CACHE_LEDGER_META_KEY)), ts);
  }

  const IMG_META_STORES = [CHAT_IMAGES_IDB_STORE, STORE_META_IDB_STORE];
  const CONV_STORES = [CONVERSATION_META_IDB_STORE, CONVERSATION_MESSAGES_IDB_STORE, ...CHAT_STREAM_STORES];
  const CONV_IMG_META_STORES = [...CONV_STORES, ...IMG_META_STORES, QUIZ_PROGRESS_IDB_STORE];

  const indexBatchSize = 100;
  let indexScheduled: Promise<void> | undefined;
  let indexReady = false;
  let lastRebuild = -Infinity;
  async function repairGeneralIndex(sequences: number[]) {
    if (!sequences.length && now() - lastRebuild < 60_000) return;
    await withTx(GENERAL_INDEX_STORES, "readwrite", tx => requeueGeneralIndex(tx, sequences));
    if (!sequences.length) lastRebuild = now();
    scheduleIndexRefresh(true);
  }

  function scheduleIndexRefresh(changed: boolean): void {
    if (changed) indexReady = false;
    if (indexReady || indexScheduled) return;
    indexScheduled = enqueue(async () => {
      try {
        indexReady = await withTx(GENERAL_INDEX_STORES, "readwrite", async tx => {
          await prepareGeneralIndexBatch(tx, indexBatchSize);
          const changes = await readGeneralMessages(tx, { dirty: indexBatchSize });
          if (!changes.length) return true;
          await applyGeneralIndexChanges(generalIndexStore(tx), changes);
          const queue = tx.objectStore(GENERAL_PENDING_IDB_STORE);
          for (const change of changes) queue.delete(change.id);
          return changes.length < indexBatchSize;
        });
      } finally {
        indexScheduled = undefined;
      }
      if (!indexReady) scheduleIndexRefresh(false);
    });
    void indexScheduled.catch(async error => {
      indexReady = false;
      if (error instanceof DamagedIndex) await repairGeneralIndex([]);
    }).catch(() => { indexReady = false; });
  }

  const addDelta = (d: AttachmentDelta, rec: Pick<StoredChatImageRecord, "id" | "kind" | "byteLength">, sign: 1 | -1): void => {
    if (inferChatAttachmentKind(rec) === "text") {
      d[1] += sign * rec.byteLength;
      d[3] += sign;
    } else {
      d[0] += sign * rec.byteLength;
      d[2] += sign;
    }
  };

  async function readChatAttachmentsLedgerInTx(
    metaStore: IDBObjectStore,
    imgStore: IDBObjectStore,
    ts: number
  ): Promise<ChatAttachmentsLedgerRecord> {
    const existing = normalizeChatAttachmentsLedger(await idbReq(metaStore.get(CHAT_ATTACHMENTS_LEDGER_META_KEY)), ts);
    if (existing) return existing;
    const d: AttachmentDelta = [0, 0, 0, 0];
    await walkCursor(imgStore, undefined, (c) => {
      const rec = normalizeStoredChatImage(c.value);
      if (rec) addDelta(d, rec, 1);
    });
    return buildChatAttachmentsLedger(d, ts);
  }

  const commitAttachmentDelta = (
    metaStore: IDBObjectStore,
    ledger: ChatAttachmentsLedgerRecord,
    d: AttachmentDelta,
    ts: number
  ): void => {
    if (d[0] || d[1] || d[2] || d[3]) {
      metaStore.put(
        buildChatAttachmentsLedger(
          [ledger.imageBytes + d[0], ledger.textBytes + d[1], ledger.imageCount + d[2], ledger.textCount + d[3]],
          ts
        )
      );
    }
  };

  const resetAttachmentLedger = (tx: IDBTransaction, ts: number): void => {
    tx.objectStore(STORE_META_IDB_STORE).put(buildChatAttachmentsLedger([0, 0, 0, 0], ts));
  };

  async function putChatImgWithDelta(
    imgStore: IDBObjectStore,
    d: AttachmentDelta,
    rec: StoredChatImageRecord,
    preserveExistingCreated: boolean,
    explicitCreatedAt?: unknown
  ): Promise<void> {
    const existing = normalizeStoredChatImage(await idbReq(imgStore.get(rec.id)));
    if (isGeneralMainStreamId(rec.conversationId) && existing && existing.conversationId !== rec.conversationId) {
      throw new Error("通用对话附件 ID 与其他会话冲突，已取消保存");
    }
    if (existing) addDelta(d, existing, -1);
    const nextRec: StoredChatImageRecord =
      explicitCreatedAt !== undefined
        ? { ...rec, createdAt: posTs(explicitCreatedAt, posTs(existing?.createdAt, rec.createdAt)) }
        : preserveExistingCreated && existing
          ? { ...rec, createdAt: posTs(existing.createdAt, rec.createdAt) }
          : rec;
    addDelta(d, nextRec, 1);
    imgStore.put(nextRec);
  }

  async function delChatImgIdsWithDelta(
    imgStore: IDBObjectStore,
    d: AttachmentDelta,
    ids: readonly string[],
    owner?: string
  ): Promise<void> {
    for (const id of ids) {
      const existing = normalizeStoredChatImage(await idbReq(imgStore.get(id)));
      if (owner && existing?.conversationId !== owner) continue;
      if (existing) addDelta(d, existing, -1);
      imgStore.delete(id);
    }
  }

  function resolveChatImageRecord(
    rawImg: PutChatImageInput | null | undefined,
    defaultConvId: string,
    ts: number
  ): { record: StoredChatImageRecord; fallbackData: string } | null {
    const id = String(rawImg?.id || "").trim();
    const conversationId = String(rawImg?.conversationId || defaultConvId).trim();
    const rawBvid = String(rawImg?.bvid ?? "").trim();
    const bvid = rawImg?.videoRef
      ? toVideoStorageIdentity(rawImg.videoRef).bvid
      : rawBvid
        ? resolveVideoStorageIdentity(rawBvid, rawImg?.cid, rawImg?.site).bvid
        : "";
    let mime = typeof rawImg?.mime === "string" ? rawImg.mime.trim() : "";
    const name = typeof rawImg?.name === "string" && rawImg.name.trim() ? rawImg.name.trim() : undefined;
    const kind = rawImg?.kind === "text" || rawImg?.kind === "image" ? rawImg.kind : undefined;
    let blob: Blob | null = null;
    let fallbackData = "";
    const rawBlob = rawImg?.blob;
    if (isBlobLike(rawBlob) && rawBlob.size > 0) {
      blob = rawBlob;
      if (!mime) mime = rawBlob.type || "application/octet-stream";
    } else {
      const rawStr = typeof rawImg?.dataUrl === "string" && rawImg.dataUrl ? rawImg.dataUrl : typeof rawImg?.data === "string" ? rawImg.data : "";
      if (rawStr) {
        const parts = chatImageDataUrlToParts(rawStr, mime);
        mime = parts.mime || mime;
        fallbackData = parts.data;
        if (parts.data) blob = base64ToChatImageBlob(parts.data, mime);
      }
    }
    if (!id || !conversationId || !mime || !blob || blob.size === 0) return null;
    return {
      fallbackData,
      record: {
        id,
        conversationId,
        bvid,
        mime,
        ...(name !== undefined ? { name } : {}),
        ...(kind !== undefined ? { kind } : {}),
        blob,
        byteLength: blob.size,
        createdAt: posTs(rawImg?.createdAt, ts),
        updatedAt: posTs(rawImg?.updatedAt, ts)
      }
    };
  }

  async function mutateAttachmentsWithLedger<T>(
    tx: IDBTransaction,
    ts: number,
    fn: (imgStore: IDBObjectStore, d: AttachmentDelta) => Promise<T>
  ): Promise<T> {
    const imgStore = tx.objectStore(CHAT_IMAGES_IDB_STORE);
    const metaStore = tx.objectStore(STORE_META_IDB_STORE);
    const ledger = await readChatAttachmentsLedgerInTx(metaStore, imgStore, ts);
    const d: AttachmentDelta = [0, 0, 0, 0];
    const out = await fn(imgStore, d);
    commitAttachmentDelta(metaStore, ledger, d, ts);
    return out;
  }

  async function listHydratedChatImages(convId?: string): Promise<ChatImageRecord[]> {
    const stored = await withTx(CHAT_IMAGES_IDB_STORE, "readonly", (tx) => {
      const store = tx.objectStore(CHAT_IMAGES_IDB_STORE);
      return collectCursor(
        convId ? store.index(CHAT_IMAGES_INDEX_CONVERSATION_ID) : store,
        convId,
        normalizeStoredChatImage
      );
    });
    return (await Promise.all(stored.map(hydrateChatImageRecord))).filter((r): r is ChatImageRecord => r !== null);
  }

  async function deleteChatImagesForConvIdsInTx(
    tx: IDBTransaction,
    convIds: readonly string[],
    ts: number
  ): Promise<string[]> {
    const imgStore = tx.objectStore(CHAT_IMAGES_IDB_STORE);
    const removed = new Set<string>();
    const idx = imgStore.index(CHAT_IMAGES_INDEX_CONVERSATION_ID);
    for (const convId of convIds) {
      await walkKeyCursor(idx, convId, (pk) => { removed.add(String(pk)); });
    }
    const list = Array.from(removed);
    if (list.length === 0) return list;
    await mutateAttachmentsWithLedger(tx, ts, (s, d) => delChatImgIdsWithDelta(s, d, list));
    return list;
  }

  async function removeMessageAssets(
    tx: IDBTransaction, id: string, ts: number,
    change: { removed: Set<string>; stale: string[] } | { messages: PersistedConversationMessage[]; activeImageIds: Set<string> }
  ) {
    if ("messages" in change || change.removed.size) {
      const progress = await readQuizProgress(tx, id);
      if (progress.length) {
        const ids = "removed" in change ? change.removed : new Set(change.messages.map(quizMessageId));
        const retained = progress.filter(row => ids.has(row.messageId) === ("messages" in change));
        if (retained.length !== progress.length) writeQuizProgress(tx, id, retained);
      }
    }
    const stale = "stale" in change ? change.stale : [];
    if ("activeImageIds" in change) {
      const index = tx.objectStore(CHAT_IMAGES_IDB_STORE).index(CHAT_IMAGES_INDEX_CONVERSATION_ID);
      await walkKeyCursor(index, id, key => {
        if (!change.activeImageIds.has(String(key))) stale.push(String(key));
      });
    }
    if (stale.length) {
      await mutateAttachmentsWithLedger(tx, ts, (s, d) => delChatImgIdsWithDelta(s, d, stale, id));
    }
  }

  async function deleteConvsAndImgsInTx(tx: IDBTransaction, convIds: readonly string[], ts: number): Promise<string[]> {
    const metaStore = tx.objectStore(CONVERSATION_META_IDB_STORE);
    const msgStore = tx.objectStore(CONVERSATION_MESSAGES_IDB_STORE);
    const quizzes = tx.objectStore(QUIZ_PROGRESS_IDB_STORE);
    for (const id of convIds) {
      await deleteChatStream(tx, id);
      metaStore.delete(id);
      msgStore.delete(id);
      quizzes.delete(id);
    }
    return deleteChatImagesForConvIdsInTx(tx, convIds, ts);
  }

  async function clearConvsAndImgsInTx(
    tx: IDBTransaction,
    ts: number,
    collectImgs: boolean
  ): Promise<{ removedIds: string[]; removedImageIds: string[] }> {
    const metaStore = tx.objectStore(CONVERSATION_META_IDB_STORE);
    const imgStore = tx.objectStore(CHAT_IMAGES_IDB_STORE);
    const removedIds: string[] = [];
    const removedImageIds: string[] = [];
    await walkKeyCursor(metaStore, undefined, (pk) => { removedIds.push(String(pk)); });
    if (collectImgs) await walkKeyCursor(imgStore, undefined, (pk) => { removedImageIds.push(String(pk)); });
    metaStore.clear();
    tx.objectStore(CONVERSATION_MESSAGES_IDB_STORE).clear();
    clearChatStreams(tx);
    tx.objectStore(QUIZ_PROGRESS_IDB_STORE).clear();
    imgStore.clear();
    resetAttachmentLedger(tx, ts);
    return { removedIds, removedImageIds };
  }

  function planConversationPrune(metas: ConversationMetaRecord[], limit: number) {
    const chatMetas = sortByUpdatedDesc(metas.filter((m) => m.kind !== LIVE_TEXT_TOOL_HISTORY_KIND));
    if (!Number.isFinite(limit) || limit <= 0 || chatMetas.length <= limit) {
      return { removedIds: [], keptCount: chatMetas.length };
    }
    const prunable = chatMetas.filter((m) => !isGeneralMainStreamId(m.id));
    const protectedCount = chatMetas.length - prunable.length;
    const keepPrunable = Math.max(0, limit - protectedCount);
    const removedIds = prunable.slice(keepPrunable).map((m) => m.id);
    return { removedIds, keptCount: chatMetas.length - removedIds.length };
  }

  async function pruneConvsInTx(
    tx: IDBTransaction,
    limit: number,
    ts: number
  ): Promise<{ removedIds: string[]; keptCount: number }> {
    const metas = await collectCursor(tx.objectStore(CONVERSATION_META_IDB_STORE), undefined, normalizeConversationMetaRecord);
    const plan = planConversationPrune(metas, limit);
    if (plan.removedIds.length) await deleteConvsAndImgsInTx(tx, plan.removedIds, ts);
    return plan;
  }

  async function planSummaryReplacement(
    tx: IDBTransaction,
    next: ConversationMetaRecord,
    body: ConversationMessagesRecord,
    candidates: readonly SummaryReplacementCandidate[],
    limit: number
  ): Promise<string[]> {
    const answer = body.kind === "chat" ? body.messages.at(-1) : undefined;
    if (!Array.isArray(candidates) || !next.isVideoContext || isGeneralMainStreamId(next.id) ||
        body.kind !== "chat" || !isReplaceableSummary(body) || answer?.stopped ||
        typeof answer?.content !== "string" || !answer.content.trim()) {
      throw new Error("新总结不完整，旧总结已保留");
    }
    const metaStore = tx.objectStore(CONVERSATION_META_IDB_STORE);
    const msgStore = tx.objectStore(CONVERSATION_MESSAGES_IDB_STORE);
    if (await idbReq(metaStore.get(next.id))) throw new Error("新总结与已有对话冲突，旧总结已保留");
    const replaced = new Set<string>();
    for (const { id, updatedAt } of candidates) {
      if (!id || id === next.id || isGeneralMainStreamId(id)) continue;
      const meta = normalizeConversationMetaRecord(await idbReq(metaStore.get(id)));
      if (!meta?.isVideoContext || meta.kind !== "chat" || meta.updatedAt !== updatedAt ||
          meta.site !== next.site || !next.bvid || meta.bvid !== next.bvid ||
          (next.site !== "youtube" && (!next.cid || meta.cid !== next.cid))) continue;
      const previous = await loadChatBody(tx, normalizeConversationMessagesRecord(await idbReq(msgStore.get(id))));
      if (previous?.kind === "chat" && previous.updatedAt === updatedAt && isReplaceableSummary(previous)) {
        replaced.add(id);
      }
    }
    if (!Number.isFinite(limit) || limit <= 0) return [...replaced];

    const metas = await collectCursor(metaStore, undefined, normalizeConversationMetaRecord);
    const remaining = metas.filter((meta) => !replaced.has(meta.id));
    const { removedIds } = planConversationPrune([...remaining, next], limit);
    const evicted = new Set<string>(removedIds);
    if (evicted.has(next.id) || candidates.some(({ id }) => evicted.has(id)) ||
        remaining.some((meta) => evicted.has(meta.id) && meta.contextKey === next.contextKey)) {
      throw new Error("对话历史已满，请提高历史条数上限或清理后重试");
    }
    return [...replaced, ...removedIds];
  }

  async function prepareChatImages(
    rawImages: unknown,
    defaultConvId: string,
    ts: number,
    failedInlineById?: Map<string, { mime: string; data: string }>
  ): Promise<StoredChatImageRecord[]> {
    const out: StoredChatImageRecord[] = [];
    for (const rawImg of Array.isArray(rawImages) ? rawImages : []) {
      const resolved = resolveChatImageRecord(rawImg as PutChatImageInput, defaultConvId, ts);
      if (!resolved) continue;
      const rec = resolved.record;
      if (typeof __BILISCRIPT_TARGET__ === "undefined" && writeInterceptor) {
        const ctx = { op: "put-chat-image" as const, pageId: "", bvid: rec.bvid, cid: "", trackKey: rec.id, key: rec.id, conversationId: rec.conversationId };
        if (failedInlineById) {
          try {
            await writeInterceptor(ctx);
          } catch {
            if (resolved.fallbackData) failedInlineById.set(rec.id, { mime: rec.mime, data: resolved.fallbackData });
            continue;
          }
        } else {
          await writeInterceptor(ctx);
        }
      }
      out.push(rec);
    }
    return out;
  }

  const putConversationsBatch = (records: readonly unknown[]) =>
    enqueue(async () => {
      if (records.length === 0) return;
      await withTx(CONV_STORES, "readwrite", async (tx) => {
        for (const rec of records) {
          const split = splitConversationRecord(rec);
          if (!split) continue;
          await putConversationRows(tx, split.meta, split.body);
          if (isGeneralMainStreamId(split.meta.id)) scheduleIndexRefresh(true);
        }
      });
    });

  async function touchPageLastUsed(pageId: string): Promise<void> {
    await withTx(SUBTITLE_IDB_STORE, "readwrite", async (tx) => {
      const store = tx.objectStore(SUBTITLE_IDB_STORE);
      const header = normalizePageHeader(await idbReq(store.get(pageId)));
      if (header) {
        header.lastUsed = now();
        store.put(header);
      }
    }, true);
  }

  async function touchArtifactsLastUsed(keys: string[]): Promise<void> {
    if (keys.length === 0) return;
    const ts = now();
    await withTx(AI_ARTIFACTS_IDB_STORE, "readwrite", async (tx) => {
      const store = tx.objectStore(AI_ARTIFACTS_IDB_STORE);
      for (const k of keys) {
        const rec = normalizeAiArtifactRecord(await idbReq(store.get(k)));
        if (rec) {
          rec.lastUsedAt = ts;
          store.put(rec);
        }
      }
    }, true);
  }

  async function computeVideoCacheUsage(): Promise<VideoCacheUsage> {
    const ledger = await withTx(STORE_META_IDB_STORE, "readonly", (tx) =>
      readLedgerInTx(tx.objectStore(STORE_META_IDB_STORE), now())
    );
    return {
      totalBytes: ledger.totalBytes,
      subtitleBytes: ledger.subtitleBytes,
      artifactBytes: ledger.artifactBytes,
      subtitlePageCount: ledger.pageCount,
      artifactCount: ledger.artifactCount,
      maxBytes: currentMaxBytes
    };
  }

  async function evictVideoCacheByCursors(
    protectedTarget: { pageId?: string; artifactKey?: string },
    ts: number
  ): Promise<{ evictedIds: string[]; evictedArtifactKeys: string[] }> {
    return withTx(
      VIDEO_CACHE_STORES,
      "readwrite",
      async (tx) => {
        const pagesStore = tx.objectStore(SUBTITLE_IDB_STORE);
        const tracksStore = tx.objectStore(SUBTITLE_TRACKS_IDB_STORE);
        const artStore = tx.objectStore(AI_ARTIFACTS_IDB_STORE);
        const metaStore = tx.objectStore(STORE_META_IDB_STORE);

        let ledger = await readLedgerInTx(metaStore, ts);
        const overBytes = ledger.totalBytes > currentMaxBytes;
        const overPages = ledger.pageCount > maxEntries;
        if (!overBytes && !overPages) return { evictedIds: [], evictedArtifactKeys: [] };

        const byteTarget = overBytes ? Math.floor(currentMaxBytes * 0.9) : currentMaxBytes;
        const deletedPages = new Set<string>();
        const deletedArts = new Set<string>();
        const pageCursor = createCursorStepper<SubtitlePageHeaderRecord>(pagesStore.index(SUBTITLE_IDB_LAST_USED_INDEX));
        const artCursor = createCursorStepper<AiArtifactRecord>(artStore.index(AI_ARTIFACTS_INDEX_LAST_USED));

        const evictPage = async (p: SubtitlePageHeaderRecord): Promise<void> => {
          if (deletedPages.has(p.id)) return;
          deletedPages.add(p.id);
          pagesStore.delete(p.id);
          await deletePageTracksInTx(tracksStore, p.id);
          ledger = applyLedgerDelta(ledger, { subtitleBytes: -p.estimatedBytes, pageCount: -1 }, ts);
          if (!p.bvid) return;
          let hasOtherPage = false;
          await walkKeyCursor(pagesStore.index(SUBTITLE_IDB_BVID_INDEX), p.bvid, (pk) => {
            if (!deletedPages.has(String(pk))) { hasOtherPage = true; return false; }
            return undefined;
          });
          if (hasOtherPage) return;
          const cascadeArts = await collectCursor(artStore.index(AI_ARTIFACTS_INDEX_BVID), p.bvid, (v) => {
            const rec = normalizeAiArtifactRecord(v);
            return rec && rec.key !== protectedTarget.artifactKey && !deletedArts.has(rec.key) ? rec : null;
          });
          for (const rec of cascadeArts) {
            artStore.delete(rec.key);
            deletedArts.add(rec.key);
            ledger = applyLedgerDelta(ledger, { artifactBytes: -rec.estimatedBytes, artifactCount: -1 }, ts);
          }
        };

        const peekPage = async (): Promise<SubtitlePageHeaderRecord | null> => {
          while (true) {
            const raw = await pageCursor.peek();
            if (!raw) return null;
            const p = normalizePageHeader(raw);
            if (!p || p.id === protectedTarget.pageId || deletedPages.has(p.id)) { pageCursor.advance(); continue; }
            return p;
          }
        };

        const peekArt = async (): Promise<AiArtifactRecord | null> => {
          while (true) {
            const raw = await artCursor.peek();
            if (!raw) return null;
            const a = normalizeAiArtifactRecord(raw);
            if (!a || a.key === protectedTarget.artifactKey || deletedArts.has(a.key)) { artCursor.advance(); continue; }
            return a;
          }
        };

        while (ledger.totalBytes > byteTarget) {
          const [p, a] = await Promise.all([peekPage(), peekArt()]);
          if (!p && !a) break;
          if (
            p !== null &&
            (a === null ||
              compareEvictOrder(
                { lastUsed: p.lastUsed, createdAt: p.createdAt, id: p.id },
                { lastUsed: a.lastUsedAt, createdAt: a.createdAt, id: a.key }
              ) <= 0)
          ) {
            pageCursor.advance();
            await evictPage(p);
          } else if (a) {
            artCursor.advance();
            artStore.delete(a.key);
            deletedArts.add(a.key);
            ledger = applyLedgerDelta(ledger, { artifactBytes: -a.estimatedBytes, artifactCount: -1 }, ts);
          }
        }

        while (ledger.pageCount > maxEntries) {
          const p = await peekPage();
          if (!p) break;
          pageCursor.advance();
          await evictPage(p);
        }

        if (deletedPages.size > 0 || deletedArts.size > 0) metaStore.put(ledger);
        return { evictedIds: Array.from(deletedPages), evictedArtifactKeys: Array.from(deletedArts) };
      },
      true
    );
  }

  async function writeSingleTrack<T extends SubtitleTrackTier>(
    ctx: SubtitleStoreWriteContext,
    tier: T,
    trackKey: string,
    buildNext: (
      existing: Extract<SubtitleTrackRow, { tier: T }> | null,
      ts: number
    ) => Extract<SubtitleTrackRow, { tier: T }> | null,
    edited?: boolean
  ): Promise<SubtitleStoreWriteResult> {
    return enqueue(async () => {
      const pageId = buildSubtitlePageId(ctx.bvid, ctx.cid);
      if (!pageId) return { ok: false, evictedIds: [], error: new Error("Invalid bvid or cid for subtitle store write") };
      try {
        if (typeof __BILISCRIPT_TARGET__ === "undefined" && writeInterceptor) await writeInterceptor({ ...ctx, pageId });
        const ts = now();
        const trackId = buildSubtitleTrackId(pageId, tier, trackKey);
        const mutation = await withTx(
          [...PAGE_STORES, ...TRACK_STORES, STORE_META_IDB_STORE],
          "readwrite",
          async (tx) => {
            const pagesStore = tx.objectStore(SUBTITLE_IDB_STORE);
            const tracksStore = tx.objectStore(SUBTITLE_TRACKS_IDB_STORE);
            const metaStore = tx.objectStore(STORE_META_IDB_STORE);
            const userPages = tx.objectStore(USER_SUBTITLE_PAGES_IDB_STORE);
            const userTracks = tx.objectStore(USER_SUBTITLE_TRACKS_IDB_STORE);
            const [rawHeader, rawTrack, prevLedger, savedHeader] = await Promise.all([
              idbReq(pagesStore.get(pageId)),
              idbReq(tracksStore.get(trackId)),
              readLedgerInTx(metaStore, ts),
              idbReq(userPages.get(pageId))
            ]);
            const saved = normalizePageHeader(savedHeader);
            const prevHeader = normalizePageHeader(rawHeader);
            const existed = Boolean(prevHeader);
            const prevPageBytes = prevHeader?.estimatedBytes ?? 0;
            const existingTrack = isSubtitleTrackRowOfTier(rawTrack, tier) ? rawTrack : null;
            const nextTrack = buildNext(existingTrack, ts);
            const header: SubtitlePageHeaderRecord = prevHeader
              ? { ...prevHeader, trackIndex: { ...prevHeader.trackIndex } }
              : { id: pageId, bvid: ctx.bvid, cid: ctx.cid, trackIndex: {}, estimatedBytes: 0, createdAt: ts, updatedAt: ts, lastUsed: ts };

            if (!nextTrack) {
              if (!existingTrack) return { changed: false, estimatedBytes: prevPageBytes, needsEviction: false };
              tracksStore.delete(trackId);
              delete header.trackIndex[trackId];
              let estBytes = 0;
              if (Object.keys(header.trackIndex).length === 0) {
                pagesStore.delete(pageId);
                metaStore.put(applyLedgerDelta(prevLedger, { subtitleBytes: -prevPageBytes, pageCount: existed ? -1 : 0 }, ts));
              } else {
                header.updatedAt = ts;
                header.lastUsed = ts;
                header.estimatedBytes = estimatePageHeaderBytes(header);
                estBytes = header.estimatedBytes;
                pagesStore.put(header);
                metaStore.put(applyLedgerDelta(prevLedger, { subtitleBytes: estBytes - prevPageBytes }, ts));
              }
              return { changed: true, estimatedBytes: estBytes, needsEviction: false };
            }

            if (hasStaleLocalSource(header, saved, nextTrack)) {
              return { changed: false, estimatedBytes: prevPageBytes, needsEviction: false };
            }
            const kind = isSubtitleTrackRowOfTier(nextTrack, "raw") ? nextTrack.data.kind : undefined;
            const local = isLocalSubtitleOrigin(kind);
            const protect = local && (kind === "srt" || kind === "manual" || edited || !!saved?.trackIndex[trackId]);
            const staleTrackIds = replacedLocalRows(header, nextTrack);
            const staleUserIds = saved ? replacedLocalRows(saved, nextTrack) : [];
            if (protect && existingTrack) staleTrackIds.push(trackId);
            for (const id of staleTrackIds) delete header.trackIndex[id];
            nextTrack.estimatedBytes = estimateRecordBytes(nextTrack);
            if (!protect) header.trackIndex[trackId] = nextTrack.estimatedBytes;
            header.updatedAt = ts;
            header.lastUsed = ts;
            const hasCache = Object.keys(header.trackIndex).length > 0;
            header.estimatedBytes = hasCache ? estimatePageHeaderBytes(header) : 0;
            if (!protect && header.estimatedBytes > currentMaxBytes) {
              throw new Error(`Subtitle page ${pageId} (${header.estimatedBytes} B) exceeds maxBytes (${currentMaxBytes} B)`);
            }

            if (protect || staleUserIds.length) {
              const asset = saved ?? { ...header, trackIndex: {} };
              for (const id of staleUserIds) {
                userTracks.delete(id);
                delete asset.trackIndex[id];
              }
              if (protect) {
                asset.trackIndex[trackId] = nextTrack.estimatedBytes;
                userTracks.put(nextTrack);
              }
              if (Object.keys(asset.trackIndex).length) {
                asset.updatedAt = asset.lastUsed = ts;
                asset.estimatedBytes = estimatePageHeaderBytes(asset);
                userPages.put(asset);
              } else {
                userPages.delete(pageId);
              }
            }
            if (protect && !staleTrackIds.length) {
              return { changed: true, estimatedBytes: nextTrack.estimatedBytes, needsEviction: false };
            }
            const nextLedger = applyLedgerDelta(
              prevLedger,
              { subtitleBytes: header.estimatedBytes - prevPageBytes, pageCount: Number(hasCache) - Number(existed) },
              ts
            );
            for (const id of staleTrackIds) tracksStore.delete(id);
            if (!protect) tracksStore.put(nextTrack);
            if (hasCache) pagesStore.put(header);
            else pagesStore.delete(pageId);
            metaStore.put(nextLedger);
            return {
              changed: true,
              estimatedBytes: header.estimatedBytes,
              needsEviction: nextLedger.totalBytes > currentMaxBytes || nextLedger.pageCount > maxEntries
            };
          },
          true
        );
        if (!mutation.changed || !mutation.needsEviction) {
          return { ok: true, evictedIds: [], estimatedBytes: mutation.estimatedBytes };
        }
        const { evictedIds, evictedArtifactKeys } = await evictVideoCacheByCursors({ pageId }, ts);
        return {
          ok: true,
          evictedIds,
          ...(evictedArtifactKeys.length > 0 ? { evictedArtifactKeys } : {}),
          estimatedBytes: mutation.estimatedBytes
        };
      } catch (err) {
        return { ok: false, evictedIds: [], error: toErr(err) };
      }
    });
  }

  async function updatePageMetaInStore(input: UpdatePageMetaInput): Promise<boolean> {
    const resolved = input.videoRef
      ? toVideoStorageIdentity(input.videoRef)
      : resolveVideoStorageIdentity(input.bvid, input.cid, input.site);
    const pageId = buildSubtitlePageId(resolved.bvid, resolved.cid);
    if (!pageId) return false;
    const cleanTitle = typeof input.title === "string" ? input.title.trim().slice(0, 500) : "";
    const cleanCoverUrl = typeof input.coverUrl === "string" ? input.coverUrl.trim().slice(0, 2048) : "";
    if (!cleanTitle && !cleanCoverUrl) return false;
    return enqueue(async () => {
      const ts = now();
      const result = await withTx([...PAGE_STORES, STORE_META_IDB_STORE], "readwrite", async (tx) => {
        const pagesStore = tx.objectStore(SUBTITLE_IDB_STORE);
        const userPagesStore = tx.objectStore(USER_SUBTITLE_PAGES_IDB_STORE);
        const metaStore = tx.objectStore(STORE_META_IDB_STORE);
        const [rawCached, rawSaved] = await Promise.all([
          idbReq(pagesStore.get(pageId)),
          idbReq(userPagesStore.get(pageId))
        ]);
        const cached = normalizePageHeader(rawCached);
        const saved = normalizePageHeader(rawSaved);
        if (!cached && !saved) return { updated: false, needsEviction: false };
        const apply = (header: SubtitlePageHeaderRecord): boolean => {
          let changed = false;
          if (cleanTitle && header.title !== cleanTitle) {
            header.title = cleanTitle;
            changed = true;
          }
          if (cleanCoverUrl && header.coverUrl !== cleanCoverUrl) {
            header.coverUrl = cleanCoverUrl;
            changed = true;
          }
          if (changed) header.estimatedBytes = estimatePageHeaderBytes(header);
          return changed;
        };
        let subtitleDelta = 0;
        let updated = false;
        if (cached) {
          const prevBytes = cached.estimatedBytes;
          if (apply(cached)) {
            pagesStore.put(cached);
            subtitleDelta = cached.estimatedBytes - prevBytes;
            updated = true;
          }
        }
        if (saved && apply(saved)) {
          userPagesStore.put(saved);
          updated = true;
        }
        let needsEviction = false;
        if (subtitleDelta !== 0) {
          const ledger = await readLedgerInTx(metaStore, ts);
          const next = applyLedgerDelta(ledger, { subtitleBytes: subtitleDelta }, ts);
          metaStore.put(next);
          needsEviction = next.totalBytes > currentMaxBytes || next.pageCount > maxEntries;
        }
        return { updated, needsEviction };
      }, true);
      if (result.needsEviction) await evictVideoCacheByCursors({ pageId }, ts);
      return result.updated;
    });
  }

  async function deleteTracksForPage(pageId: string, predicate: (row: SubtitleTrackRow) => boolean): Promise<string[]> {
    const ts = now();
    return withTx(
      [SUBTITLE_IDB_STORE, SUBTITLE_TRACKS_IDB_STORE, STORE_META_IDB_STORE],
      "readwrite",
      async (tx) => {
        const pagesStore = tx.objectStore(SUBTITLE_IDB_STORE);
        const tracksStore = tx.objectStore(SUBTITLE_TRACKS_IDB_STORE);
        const metaStore = tx.objectStore(STORE_META_IDB_STORE);
        const header = normalizePageHeader(await idbReq(pagesStore.get(pageId)));
        if (!header) return [];
        const prevBytes = header.estimatedBytes;
        const removedKeys: string[] = [];
        const toDelete: string[] = [];
        await walkCursor(tracksStore.index(SUBTITLE_TRACKS_INDEX_PAGE_ID), pageId, (c) => {
          if (isSubtitleTrackRow(c.value) && predicate(c.value)) {
            toDelete.push(c.value.trackId);
            removedKeys.push(c.value.key);
          }
        });
        if (removedKeys.length === 0) return [];
        for (const tid of toDelete) {
          tracksStore.delete(tid);
          delete header.trackIndex[tid];
        }
        const ledger = await readLedgerInTx(metaStore, ts);
        if (Object.keys(header.trackIndex).length === 0) {
          pagesStore.delete(pageId);
          metaStore.put(applyLedgerDelta(ledger, { subtitleBytes: -prevBytes, pageCount: -1 }, ts));
        } else {
          header.updatedAt = ts;
          header.estimatedBytes = estimatePageHeaderBytes(header);
          pagesStore.put(header);
          metaStore.put(applyLedgerDelta(ledger, { subtitleBytes: header.estimatedBytes - prevBytes }, ts));
        }
        return removedKeys;
      },
      true
    );
  }

  async function evictFamilyArtifactsByKeepVideos(
    family: AiArtifactFamily,
    keepVideos: number,
    protectedBvid: string,
    ts: number
  ): Promise<string[]> {
    return withTx([AI_ARTIFACTS_IDB_STORE, STORE_META_IDB_STORE], "readwrite", async (tx) => {
      const artStore = tx.objectStore(AI_ARTIFACTS_IDB_STORE);
      const metaStore = tx.objectStore(STORE_META_IDB_STORE);
      const byBvid = new Map<string, { maxLastUsedAt: number; maxCreatedAt: number; keys: string[]; bytes: number }>();
      const range =
        typeof IDBKeyRange !== "undefined" && typeof IDBKeyRange.bound === "function"
          ? IDBKeyRange.bound([family, ""], [family, "\uffff"])
          : null;
      await walkCursor(artStore.index(AI_ARTIFACTS_INDEX_FAMILY_BVID), range, (c) => {
        const rec = normalizeAiArtifactRecord(c.value);
        if (!rec || rec.family !== family) return;
        let bucket = byBvid.get(rec.bvid);
        if (!bucket) {
          bucket = { maxLastUsedAt: rec.lastUsedAt, maxCreatedAt: rec.createdAt, keys: [], bytes: 0 };
          byBvid.set(rec.bvid, bucket);
        }
        bucket.maxLastUsedAt = Math.max(bucket.maxLastUsedAt, rec.lastUsedAt);
        bucket.maxCreatedAt = Math.max(bucket.maxCreatedAt, rec.createdAt);
        bucket.keys.push(rec.key);
        bucket.bytes += rec.estimatedBytes;
      });
      if (byBvid.size <= keepVideos) return [];
      const candidates = Array.from(byBvid.entries())
        .filter(([bvid]) => bvid !== protectedBvid)
        .sort((a, b) =>
          a[1].maxLastUsedAt - b[1].maxLastUsedAt ||
          a[1].maxCreatedAt - b[1].maxCreatedAt ||
          a[0].localeCompare(b[0])
        );
      let remaining = byBvid.size;
      const evictedKeys: string[] = [];
      let freedBytes = 0;
      for (const [, bucket] of candidates) {
        if (remaining <= keepVideos) break;
        for (const k of bucket.keys) { artStore.delete(k); evictedKeys.push(k); }
        freedBytes += bucket.bytes;
        remaining -= 1;
      }
      if (evictedKeys.length > 0) {
        const prevLedger = await readLedgerInTx(metaStore, ts);
        metaStore.put(applyLedgerDelta(prevLedger, { artifactBytes: -freedBytes, artifactCount: -evictedKeys.length }, ts));
      }
      return evictedKeys;
    }, true);
  }

  return {
    getPageRecord: (bvid, cid, site) =>
      enqueue(async () => {
        const resolved = resolveVideoStorageIdentity(bvid, cid, site);
        const pageId = buildSubtitlePageId(resolved.bvid, resolved.cid);
        if (!pageId) return null;
        return withTx([...PAGE_STORES, ...TRACK_STORES], "readonly", async (tx) => {
          const [cached, saved] = await Promise.all(PAGE_STORES.map(async name =>
            normalizePageHeader(await idbReq(tx.objectStore(name).get(pageId)))
          ));
          const header = cached && saved ? mergePageHeaders(cached, saved) : cached ?? saved;
          if (!header) return null;
          const tracks = await Promise.all(TRACK_STORES.map(name =>
            collectCursor(tx.objectStore(name).index(SUBTITLE_TRACKS_INDEX_PAGE_ID), pageId,
              (v) => isSubtitleTrackRow(v) ? v : null)
          ));
          return assemblePageRecord(header, tracks.flat());
        });
      }),

    rememberTrack: (bvid, cid, trackId) =>
      enqueue(async () => {
        const pageId = buildSubtitlePageId(bvid, cid);
        if (!pageId || !trackId) return;
        const ts = now();
        await withTx([...PAGE_STORES, STORE_META_IDB_STORE], "readwrite", async (tx) => {
          const userPages = tx.objectStore(USER_SUBTITLE_PAGES_IDB_STORE);
          const saved = normalizePageHeader(await idbReq(userPages.get(pageId)));
          if (saved) {
            if (saved.preferredTrackId !== trackId) {
              saved.preferredTrackId = trackId;
              saved.lastUsed = ts;
              saved.estimatedBytes = estimatePageHeaderBytes(saved);
              userPages.put(saved);
            }
            return;
          }
          const pages = tx.objectStore(SUBTITLE_IDB_STORE);
          const header = normalizePageHeader(await idbReq(pages.get(pageId)));
          if (!header || header.preferredTrackId === trackId) return;
          const prevBytes = header.estimatedBytes;
          header.preferredTrackId = trackId;
          header.lastUsed = ts;
          header.estimatedBytes = estimatePageHeaderBytes(header);
          if (header.estimatedBytes > currentMaxBytes) return;
          const meta = tx.objectStore(STORE_META_IDB_STORE);
          const ledger = await readLedgerInTx(meta, ts);
          pages.put(header);
          meta.put(applyLedgerDelta(ledger, { subtitleBytes: header.estimatedBytes - prevBytes }, ts));
        }, true);
      }),

    listPageHeaders: () => enqueue(() => withTx(PAGE_STORES, "readonly", listPageHeadersInTx)),
    updatePageMeta: (input) => updatePageMetaInStore(input),

    listPageRecords: () =>
      enqueue(() =>
        withTx([...PAGE_STORES, ...TRACK_STORES], "readonly", async (tx) => {
          const headers = await listPageHeadersInTx(tx);
          if (!headers.length) return [];
          const tracks = new Map<string, SubtitleTrackRow[]>();
          for (const header of headers) tracks.set(header.id, []);
          for (const name of TRACK_STORES) {
            await walkCursor(tx.objectStore(name), undefined, ({ value }) => {
              if (isSubtitleTrackRow(value)) tracks.get(value.pageId)?.push(value);
            });
          }
          return headers.map((header) => assemblePageRecord(header, tracks.get(header.id) ?? []));
        })
      ),

    getRawTrack: (bvid, cid, trackKey, site) =>
      enqueue(async () => {
        const resolved = resolveVideoStorageIdentity(bvid, cid, site);
        const pageId = buildSubtitlePageId(resolved.bvid, resolved.cid);
        const key = String(trackKey || "").trim();
        if (!pageId || !key) return null;
        const trackId = buildSubtitleTrackId(pageId, "raw", key);
        const row = await withTx(TRACK_STORES, "readonly", async (tx) =>
          await idbReq(tx.objectStore(SUBTITLE_TRACKS_IDB_STORE).get(trackId)) ??
          await idbReq(tx.objectStore(USER_SUBTITLE_TRACKS_IDB_STORE).get(trackId))
        );
        const items = isSubtitleTrackRowOfTier(row, "raw") ? row.data.items : undefined;
        if (!Array.isArray(items) || items.length === 0) return null;
        await touchPageLastUsed(pageId);
        return items.map((item) => ({ ...item }));
      }),

    async putRawTrack({ videoRef, bvid, cid, site, trackKey, lang, kind, edited, items }) {
      const resolved = videoRef ? toVideoStorageIdentity(videoRef) : resolveVideoStorageIdentity(bvid, cid, site);
      const cleanTrackKey = String(trackKey || "").trim();
      const sanitized = sanitizeMonolingualItems(items);
      if (!cleanTrackKey || sanitized.length === 0) return { ok: true, evictedIds: [] };
      const pageId = buildSubtitlePageId(resolved.bvid, resolved.cid);
      return writeSingleTrack(
        { op: "put-raw", pageId, bvid: resolved.bvid, cid: resolved.cid, trackKey: cleanTrackKey },
        "raw",
        cleanTrackKey,
        (_existing, ts) => ({
          trackId: buildSubtitleTrackId(pageId, "raw", cleanTrackKey),
          pageId,
          tier: "raw",
          key: cleanTrackKey,
          data: { trackKey: cleanTrackKey, ...(lang ? { lang } : {}), ...(kind ? { kind } : {}), items: sanitized, updatedAt: ts },
          estimatedBytes: 0,
          updatedAt: ts
        }),
        edited
      );
    },

    getSegmentedTrack: (bvid, cid, trackKey, segmentationSig, site) =>
      enqueue(async () => {
        const resolved = resolveVideoStorageIdentity(bvid, cid, site);
        const pageId = buildSubtitlePageId(resolved.bvid, resolved.cid);
        const cleanTrackKey = String(trackKey || "").trim();
        const cleanSig = String(segmentationSig || "").trim();
        if (!pageId || !cleanTrackKey || !cleanSig) return null;
        const mapKey = buildSegmentedTrackMapKey(cleanTrackKey, cleanSig);
        const row = await withTx(SUBTITLE_TRACKS_IDB_STORE, "readonly", (tx) =>
          idbReq(tx.objectStore(SUBTITLE_TRACKS_IDB_STORE).get(buildSubtitleTrackId(pageId, "segmented", mapKey)))
        );
        const items = isSubtitleTrackRowOfTier(row, "segmented") ? row.data.items : undefined;
        if (!Array.isArray(items) || items.length === 0) return null;
        await touchPageLastUsed(pageId);
        return items.map((item) => ({ ...item }));
      }),

    async putSegmentedTrack({ videoRef, bvid, cid, site, trackKey, segmentationSig, items }) {
      const resolved = videoRef ? toVideoStorageIdentity(videoRef) : resolveVideoStorageIdentity(bvid, cid, site);
      const cleanTrackKey = String(trackKey || "").trim();
      const cleanSig = String(segmentationSig || "").trim();
      const sanitized = sanitizeMonolingualItems(items);
      if (!cleanTrackKey || !cleanSig || sanitized.length === 0) return { ok: true, evictedIds: [] };
      const mapKey = buildSegmentedTrackMapKey(cleanTrackKey, cleanSig);
      const pageId = buildSubtitlePageId(resolved.bvid, resolved.cid);
      return writeSingleTrack(
        { op: "put-segmented", pageId, bvid: resolved.bvid, cid: resolved.cid, trackKey: mapKey },
        "segmented",
        mapKey,
        (_existing, ts) => ({
          trackId: buildSubtitleTrackId(pageId, "segmented", mapKey),
          pageId,
          tier: "segmented",
          key: mapKey,
          data: { key: mapKey, trackKey: cleanTrackKey, segmentationSig: cleanSig, items: sanitized, updatedAt: ts },
          estimatedBytes: 0,
          updatedAt: ts
        })
      );
    },

    getTranslatedTrack: (bvid, cid, sourceTrackKey, targetLang, translationSig, site) =>
      enqueue(async () => {
        const resolved = resolveVideoStorageIdentity(bvid, cid, site);
        const pageId = buildSubtitlePageId(resolved.bvid, resolved.cid);
        const cleanSource = String(sourceTrackKey || "").trim();
        const cleanLang = String(targetLang || "").trim();
        if (!pageId || !cleanSource || !cleanLang) return null;

        let hit: TranslatedSubtitleTrackRecord | undefined;
        if (translationSig) {
          const exactKey = buildTranslatedTrackMapKey(cleanSource, cleanLang, translationSig);
          const exactRow = await withTx(SUBTITLE_TRACKS_IDB_STORE, "readonly", (tx) =>
            idbReq(tx.objectStore(SUBTITLE_TRACKS_IDB_STORE).get(buildSubtitleTrackId(pageId, "translated", exactKey)))
          );
          if (isSubtitleTrackRowOfTier(exactRow, "translated")) {
            hit = exactRow.data;
          }
        } else {
          const candidates = await withTx(SUBTITLE_TRACKS_IDB_STORE, "readonly", (tx) =>
            collectCursor(tx.objectStore(SUBTITLE_TRACKS_IDB_STORE).index(SUBTITLE_TRACKS_INDEX_PAGE_ID), pageId, (v) => {
              if (!isSubtitleTrackRowOfTier(v, "translated")) return null;
              return v.data.sourceTrackKey === cleanSource && v.data.targetLang === cleanLang ? v.data : null;
            })
          );
          candidates.sort(
            (a, b) =>
              b.updatedAt - a.updatedAt ||
              (a.translationSig === "legacy" ? 1 : 0) - (b.translationSig === "legacy" ? 1 : 0) ||
              b.items.length - a.items.length
          );
          hit = candidates[0];
        }
        if (!hit || !Array.isArray(hit.items) || hit.items.length === 0) return null;
        await touchPageLastUsed(pageId);
        return hit.items.map((item) => ({ ...item }));
      }),

    async upsertTranslatedTrack({ videoRef, bvid, cid, site, sourceTrackKey, targetLang, translationSig, mode, items, replaceRange }) {
      const resolved = videoRef ? toVideoStorageIdentity(videoRef) : resolveVideoStorageIdentity(bvid, cid, site);
      const cleanSource = String(sourceTrackKey || "").trim();
      const cleanLang = String(targetLang || "").trim();
      const cleanSig = String(translationSig || "").trim() || "legacy";
      const sanitizedIncoming = sanitizeTranslatedItems(items);
      if (!cleanSource || !cleanLang || (sanitizedIncoming.length === 0 && !replaceRange)) return { ok: true, evictedIds: [] };
      const mapKey = buildTranslatedTrackMapKey(cleanSource, cleanLang, cleanSig);
      const pageId = buildSubtitlePageId(resolved.bvid, resolved.cid);
      return writeSingleTrack(
        { op: "upsert-translated", pageId, bvid: resolved.bvid, cid: resolved.cid, trackKey: mapKey },
        "translated",
        mapKey,
        (existing, ts) => {
          const merged = mergeTranslatedItems(
            existing?.data.items ?? [],
            sanitizedIncoming,
            replaceRange
          );
          if (merged.length === 0) return null;
          return {
            trackId: buildSubtitleTrackId(pageId, "translated", mapKey),
            pageId,
            tier: "translated",
            key: mapKey,
            data: {
              key: mapKey,
              sourceTrackKey: cleanSource,
              targetLang: cleanLang,
              translationSig: cleanSig,
              ...(mode ? { mode } : {}),
              items: merged,
              updatedAt: ts
            },
            estimatedBytes: 0,
            updatedAt: ts
          };
        }
      );
    },

    deleteTrackEntry: ({ videoRef, bvid, cid, site, tier, key }) =>
      enqueue(async () => {
        const resolved = videoRef ? toVideoStorageIdentity(videoRef) : resolveVideoStorageIdentity(bvid, cid, site);
        const pageId = buildSubtitlePageId(resolved.bvid, resolved.cid);
        const cleanKey = String(key || "").trim();
        if (!pageId || !cleanKey) return false;
        const removed = await deleteTracksForPage(pageId, (row) => {
          if (tier === "rawTracks") return row.tier === "raw" && row.key === cleanKey;
          if (tier === "translatedTracks") return row.tier === "translated" && row.key === cleanKey;
          return row.tier === "segmented" && (row.key === cleanKey || row.data.trackKey === cleanKey);
        });
        return removed.length > 0;
      }),

    pruneAsrVariants: ({ bvid, cid, keepTrackKey = "", site }) =>
      enqueue(async () => {
        const resolved = resolveVideoStorageIdentity(bvid, cid, site);
        const pageId = buildSubtitlePageId(resolved.bvid, resolved.cid);
        if (!pageId) return [];
        const removedRaw: string[] = [];
        await deleteTracksForPage(pageId, (row) => {
          if (row.tier === "raw" && isAsrVariantSourceKey(row.key) && row.key !== keepTrackKey) {
            removedRaw.push(row.key);
            return true;
          }
          if (row.tier === "segmented") {
            const segTrackKey = row.data.trackKey;
            if (isAsrVariantSourceKey(segTrackKey) && segTrackKey !== keepTrackKey) return true;
          }
          return false;
        });
        return removedRaw;
      }),

    clearTranslatedTracksForPage: ({ bvid, cid, sourceTrackKey, targetLang, site }) =>
      enqueue(async () => {
        const resolved = resolveVideoStorageIdentity(bvid, cid, site);
        const pageId = buildSubtitlePageId(resolved.bvid, resolved.cid);
        if (!pageId) return [];
        const cleanTargetLang = targetLang ? String(targetLang).trim() : "";
        return deleteTracksForPage(
          pageId,
          (row) =>
            row.tier === "translated" &&
            (!sourceTrackKey || row.data.sourceTrackKey === sourceTrackKey) &&
            (!cleanTargetLang || row.data.targetLang === cleanTargetLang)
        );
      }),

    getAiArtifact: <TPayload = unknown>(key: string) =>
      enqueue(async (): Promise<AiArtifactRecord<TPayload> | null> => {
        const cleanKey = String(key || "").trim();
        if (!cleanKey) return null;
        const record = normalizeAiArtifactRecord(
          await withTx(AI_ARTIFACTS_IDB_STORE, "readonly", (tx) => idbReq(tx.objectStore(AI_ARTIFACTS_IDB_STORE).get(cleanKey)))
        );
        if (!record) return null;
        await touchArtifactsLastUsed([cleanKey]);
        return cloneValue(record) as AiArtifactRecord<TPayload>;
      }),

    readAiArtifactPayloadRaw: <TPayload = unknown>(key: string) =>
      enqueue(async (): Promise<TPayload | null> => {
        const cleanKey = String(key || "").trim();
        if (!cleanKey) return null;
        const record = normalizeAiArtifactRecord(
          await withTx(AI_ARTIFACTS_IDB_STORE, "readonly", (tx) => idbReq(tx.objectStore(AI_ARTIFACTS_IDB_STORE).get(cleanKey)))
        );
        return record ? (record.payload as TPayload) : null;
      }),

    getAiArtifactsMany: <TPayload = unknown>(keys: string[]) =>
      enqueue(async (): Promise<Array<AiArtifactRecord<TPayload> | null>> => {
        const cleanKeys = (Array.isArray(keys) ? keys : []).map((k) => String(k || "").trim());
        if (cleanKeys.length === 0) return [];
        const raw = await withTx(AI_ARTIFACTS_IDB_STORE, "readonly", (tx) => {
          const s = tx.objectStore(AI_ARTIFACTS_IDB_STORE);
          return Promise.all(cleanKeys.map((k) => idbReq(s.get(k))));
        });
        const hits = raw.map((item) => normalizeAiArtifactRecord(item));
        const hitKeys = hits.filter((rec): rec is AiArtifactRecord => rec !== null).map((r) => r.key);
        if (hitKeys.length > 0) await touchArtifactsLastUsed(hitKeys);
        return hits.map((rec) => (rec ? (cloneValue(rec) as AiArtifactRecord<TPayload>) : null));
      }),

    putAiArtifact: <TPayload = unknown>(input: PutAiArtifactInput<TPayload>) =>
      enqueue(async (): Promise<AiArtifactWriteResult> => {
        const cleanKey = String(input?.key || "").trim();
        const parsed = parseAiArtifactKey(cleanKey);
        const family = isAiArtifactFamily(input?.family) ? input.family : parsed?.family;
        const resolved = input?.videoRef
          ? toVideoStorageIdentity(input.videoRef)
          : resolveVideoStorageIdentity(String(input?.bvid ?? parsed?.bvid ?? "").trim(), String(input?.cid ?? parsed?.cid ?? "").trim(), input?.site);
        const { bvid, cid } = resolved;
        if (!cleanKey || !family || !bvid || input?.payload === undefined || input?.payload === null) {
          return { ok: false, evictedKeys: [], error: new Error("Invalid ai_artifact key, family, bvid or payload") };
        }
        try {
          if (typeof __BILISCRIPT_TARGET__ === "undefined" && writeInterceptor) {
            await writeInterceptor({ op: "put-ai-artifact", pageId: buildSubtitlePageId(bvid, cid), bvid, cid, trackKey: cleanKey, family, key: cleanKey });
          }
          const ts = now();
          const writeRes = await withTx([AI_ARTIFACTS_IDB_STORE, STORE_META_IDB_STORE], "readwrite", async (tx) => {
            const artStore = tx.objectStore(AI_ARTIFACTS_IDB_STORE);
            const metaStore = tx.objectStore(STORE_META_IDB_STORE);
            const [prevRaw, prevLedger] = await Promise.all([idbReq(artStore.get(cleanKey)), readLedgerInTx(metaStore, ts)]);
            const prev = normalizeAiArtifactRecord(prevRaw);
            const record: AiArtifactRecord<TPayload> = {
              key: cleanKey,
              family,
              bvid,
              cid,
              payload: cloneValue(input.payload),
              estimatedBytes: 0,
              createdAt: posTs(input.createdAt, posTs(prev?.createdAt, ts)),
              updatedAt: posTs(input.updatedAt, ts),
              lastUsedAt: posTs(input.lastUsedAt, ts)
            };
            record.estimatedBytes = estimateAiArtifactRecordBytes(record);
            if (record.estimatedBytes > currentMaxBytes) {
              throw new Error(`AI artifact ${cleanKey} (${record.estimatedBytes} B) exceeds maxBytes (${currentMaxBytes} B)`);
            }
            const nextLedger = applyLedgerDelta(
              prevLedger,
              { artifactBytes: record.estimatedBytes - (prev?.estimatedBytes ?? 0), artifactCount: prev ? 0 : 1 },
              ts
            );
            artStore.put(record);
            metaStore.put(nextLedger);
            return { estimatedBytes: record.estimatedBytes, needsEviction: nextLedger.totalBytes > currentMaxBytes };
          }, true);
          const rawLimit = explicitKeepVideosMap?.[family];
          const familyEvictedKeys =
            rawLimit !== undefined
              ? await evictFamilyArtifactsByKeepVideos(family, Math.max(1, Math.floor(Number(rawLimit) || AI_ARTIFACT_FAMILY_KEEP_VIDEOS[family])), bvid, ts)
              : [];
          const { evictedArtifactKeys } = writeRes.needsEviction
            ? await evictVideoCacheByCursors({ artifactKey: cleanKey }, ts)
            : { evictedArtifactKeys: [] };
          return {
            ok: true,
            evictedKeys: Array.from(new Set([...familyEvictedKeys, ...evictedArtifactKeys])),
            estimatedBytes: writeRes.estimatedBytes
          };
        } catch (err) {
          return { ok: false, evictedKeys: [], error: toErr(err) };
        }
      }),

    deleteAiArtifact: (key) =>
      enqueue(async () => {
        const cleanKey = String(key || "").trim();
        if (!cleanKey) return false;
        const ts = now();
        return withTx([AI_ARTIFACTS_IDB_STORE, STORE_META_IDB_STORE], "readwrite", async (tx) => {
          const artStore = tx.objectStore(AI_ARTIFACTS_IDB_STORE);
          const metaStore = tx.objectStore(STORE_META_IDB_STORE);
          const rec = normalizeAiArtifactRecord(await idbReq(artStore.get(cleanKey)));
          if (!rec) return false;
          artStore.delete(cleanKey);
          metaStore.put(applyLedgerDelta(await readLedgerInTx(metaStore, ts), { artifactBytes: -rec.estimatedBytes, artifactCount: -1 }, ts));
          return true;
        }, true);
      }),

    listAiArtifactsByFamilyBvid: (family, bvid, keyPrefix = "", site) =>
      enqueue(async () => {
        const prefix = String(keyPrefix || "");
        const parsedPrefix = prefix ? parseAiArtifactKey(prefix) : null;
        const prefixRef = parsedPrefix
          ? fromLegacyVideoStoragePair({ bvid: parsedPrefix.bvid, cid: parsedPrefix.cid })
          : null;
        const effectiveSite = site !== undefined ? site : prefixRef?.site;
        const cleanBvid = resolveVideoStorageIdentity(bvid, undefined, effectiveSite).bvid;
        if (!isAiArtifactFamily(family) || !cleanBvid) return [];
        const records = await withTx(AI_ARTIFACTS_IDB_STORE, "readonly", (tx) =>
          collectCursor(tx.objectStore(AI_ARTIFACTS_IDB_STORE).index(AI_ARTIFACTS_INDEX_FAMILY_BVID), [family, cleanBvid], normalizeAiArtifactRecord)
        );
        const matched = prefix ? records.filter((rec) => rec.key.startsWith(prefix)) : records;
        if (matched.length > 0) await touchArtifactsLastUsed(matched.map((r) => r.key));
        return matched.map(cloneValue);
      }),

    listAiArtifactsByBvid: (bvid, site) =>
      enqueue(async () => {
        const cleanBvid = resolveVideoStorageIdentity(bvid, undefined, site).bvid;
        if (!cleanBvid) return [];
        return withTx(AI_ARTIFACTS_IDB_STORE, "readonly", (tx) =>
          collectCursor(tx.objectStore(AI_ARTIFACTS_IDB_STORE).index(AI_ARTIFACTS_INDEX_BVID), cleanBvid, normalizeAiArtifactRecord)
        );
      }),

    listAllAiArtifacts: () =>
      enqueue(() =>
        withTx(AI_ARTIFACTS_IDB_STORE, "readonly", (tx) =>
          collectCursor(tx.objectStore(AI_ARTIFACTS_IDB_STORE), undefined, normalizeAiArtifactRecord)
        )
      ),

    clearVideoCache: () =>
      enqueue(() => withTx(VIDEO_CACHE_STORES, "readwrite", async (tx) => {
        tx.objectStore(SUBTITLE_TRACKS_IDB_STORE).clear();
        tx.objectStore(SUBTITLE_IDB_STORE).clear();
        tx.objectStore(AI_ARTIFACTS_IDB_STORE).clear();
        tx.objectStore(STORE_META_IDB_STORE).put(createEmptyLedger(now()));
      })),

    clearVideo: (bvid, cid, site) =>
      enqueue(async () => {
        const hasCid = cid !== undefined && cid !== null && String(cid).trim() !== "";
        const resolved = resolveVideoStorageIdentity(bvid, hasCid ? cid : "", site);
        if (!resolved.bvid) return { removedPageIds: [], removedArtifactKeys: [] };
        const cleanBvid = resolved.bvid;
        const cleanCid = hasCid ? resolved.cid : "";
        const ts = now();
        return withTx(
          VIDEO_CACHE_STORES,
          "readwrite",
          async (tx) => {
            const pagesStore = tx.objectStore(SUBTITLE_IDB_STORE);
            const tracksStore = tx.objectStore(SUBTITLE_TRACKS_IDB_STORE);
            const artStore = tx.objectStore(AI_ARTIFACTS_IDB_STORE);
            const metaStore = tx.objectStore(STORE_META_IDB_STORE);
            const removedPageIds: string[] = [];
            const removedArtifactKeys: string[] = [];
            let freedSubBytes = 0;
            let freedArtBytes = 0;

            const headersToDelete = cleanCid
              ? [normalizePageHeader(await idbReq(pagesStore.get(buildSubtitlePageId(cleanBvid, cleanCid))))].filter((h): h is SubtitlePageHeaderRecord => Boolean(h))
              : await collectCursor(pagesStore.index(SUBTITLE_IDB_BVID_INDEX), cleanBvid, normalizePageHeader);
            for (const h of headersToDelete) {
              pagesStore.delete(h.id);
              await deletePageTracksInTx(tracksStore, h.id);
              removedPageIds.push(h.id);
              freedSubBytes += h.estimatedBytes;
            }
            const arts = await collectCursor(artStore.index(AI_ARTIFACTS_INDEX_BVID), cleanBvid, normalizeAiArtifactRecord);
            for (const rec of arts) {
              if (cleanCid && rec.cid !== cleanCid) continue;
              artStore.delete(rec.key);
              removedArtifactKeys.push(rec.key);
              freedArtBytes += rec.estimatedBytes;
            }
            if (removedPageIds.length > 0 || removedArtifactKeys.length > 0) {
              metaStore.put(
                applyLedgerDelta(
                  await readLedgerInTx(metaStore, ts),
                  {
                    subtitleBytes: -freedSubBytes,
                    artifactBytes: -freedArtBytes,
                    pageCount: -removedPageIds.length,
                    artifactCount: -removedArtifactKeys.length
                  },
                  ts
                )
              );
            }
            return { removedPageIds, removedArtifactKeys };
          },
          true
        );
      }),

    getChatImage: (id) =>
      enqueue(async () => {
        const cleanId = String(id || "").trim();
        if (!cleanId) return null;
        const stored = normalizeStoredChatImage(
          await withTx(CHAT_IMAGES_IDB_STORE, "readonly", (tx) => idbReq(tx.objectStore(CHAT_IMAGES_IDB_STORE).get(cleanId)))
        );
        return hydrateChatImageRecord(stored);
      }),

    getChatImagesMany: (ids) =>
      enqueue(async () => {
        const cleanIds = (Array.isArray(ids) ? ids : []).map((id) => String(id || "").trim());
        if (cleanIds.length === 0) return [];
        const raw = await withTx(CHAT_IMAGES_IDB_STORE, "readonly", (tx) => {
          const s = tx.objectStore(CHAT_IMAGES_IDB_STORE);
          return Promise.all(cleanIds.map((id) => idbReq(s.get(id))));
        });
        return Promise.all(raw.map((item) => hydrateChatImageRecord(normalizeStoredChatImage(item))));
      }),

    putChatImage: (input) =>
      enqueue(async (): Promise<ChatImageWriteResult> => {
        const ts = now();
        const resolved = resolveChatImageRecord(input, "", ts);
        if (!resolved) {
          return { ok: false, evictedIds: [], error: new Error("Invalid chat_image id, conversationId, mime or data") };
        }
        const rec = resolved.record;
        try {
          if (typeof __BILISCRIPT_TARGET__ === "undefined" && writeInterceptor) {
            await writeInterceptor({ op: "put-chat-image", pageId: "", bvid: rec.bvid, cid: "", trackKey: rec.id, key: rec.id, conversationId: rec.conversationId });
          }
          await withTx(IMG_META_STORES, "readwrite", (tx) =>
            mutateAttachmentsWithLedger(tx, ts, (s, d) => putChatImgWithDelta(s, d, rec, true, input?.createdAt))
          );
          return { ok: true, evictedIds: [], estimatedBytes: rec.byteLength };
        } catch (err) {
          return { ok: false, evictedIds: [], error: toErr(err) };
        }
      }),

    deleteChatImages: (ids) =>
      enqueue(async () => {
        const uniqueIds = cleanIdList(ids);
        if (uniqueIds.length > 0) {
          const ts = now();
          await withTx(IMG_META_STORES, "readwrite", (tx) =>
            mutateAttachmentsWithLedger(tx, ts, (s, d) => delChatImgIdsWithDelta(s, d, uniqueIds))
          );
        }
        return uniqueIds;
      }),

    deleteChatImagesByConversationIds: (conversationIds) =>
      enqueue(async () => {
        const uniqueConvIds = cleanIdList(conversationIds);
        if (uniqueConvIds.length === 0) return [];
        const ts = now();
        return withTx(IMG_META_STORES, "readwrite", (tx) => deleteChatImagesForConvIdsInTx(tx, uniqueConvIds, ts));
      }),

    pruneChatImages: (input) =>
      enqueue(() => {
        const validConvIds = new Set(cleanIdList(input?.validConversationIds));
        const keepIds = Array.isArray(input?.keepImageIds) ? new Set(cleanIdList(input.keepImageIds)) : null;
        const ts = now();
        return withTx(IMG_META_STORES, "readwrite", (tx) =>
          mutateAttachmentsWithLedger(tx, ts, async (imgStore, d) => {
            const removed: string[] = [];
            await walkCursor(imgStore, undefined, (c) => {
              if (!isPlainObject(c.value)) return;
              const id = typeof c.value.id === "string" ? c.value.id.trim() : "";
              const convId = typeof c.value.conversationId === "string" ? c.value.conversationId.trim() : "";
              if (id && (!convId || !validConvIds.has(convId) || (keepIds !== null && !keepIds.has(id)))) {
                const existing = normalizeStoredChatImage(c.value);
                if (existing) addDelta(d, existing, -1);
                c.delete();
                removed.push(id);
              }
            });
            return removed;
          })
        );
      }),

    clearAllChatImages: () =>
      enqueue(() => {
        const ts = now();
        return withTx(IMG_META_STORES, "readwrite", async (tx) => {
          const store = tx.objectStore(CHAT_IMAGES_IDB_STORE);
          const ids: string[] = [];
          await walkKeyCursor(store, undefined, (pk) => { ids.push(String(pk)); });
          store.clear();
          resetAttachmentLedger(tx, ts);
          return ids;
        });
      }),

    listChatImagesByConversationId: (conversationId) =>
      enqueue(async () => {
        const cleanConvId = String(conversationId || "").trim();
        return cleanConvId ? listHydratedChatImages(cleanConvId) : [];
      }),

    listAllChatImages: () => enqueue(() => listHydratedChatImages()),

    getConversationBytes: () =>
      enqueue(() => withTx(CONV_STORES, "readwrite", async (tx) => {
        const metaStore = tx.objectStore(CONVERSATION_META_IDB_STORE);
        const messages = tx.objectStore(CONVERSATION_MESSAGES_IDB_STORE);
        const cursor = createCursorStepper<ConversationMetaRecord & { historyBytes?: number }>(metaStore);
        let total = 0;
        for (let meta = await cursor.peek(); meta; meta = await cursor.peek()) {
          if (isFiniteNumber(meta.historyBytes)) {
            total += meta.historyBytes;
          } else {
            const measured = measuredConversationMeta(meta, await idbReq(messages.get(meta.id)));
            metaStore.put(measured);
            total += measured.historyBytes;
          }
          cursor.advance();
        }
        return total;
      })),

    getChatAttachmentsUsage: () =>
      enqueue(async () => {
        const ts = now();
        const { key: _k, updatedAt: _u, ...usage } = await withTx(IMG_META_STORES, "readonly", (tx) =>
          readChatAttachmentsLedgerInTx(
            tx.objectStore(STORE_META_IDB_STORE),
            tx.objectStore(CHAT_IMAGES_IDB_STORE),
            ts
          )
        );
        return usage;
      }),

    getVideoCacheUsage: () => enqueue(() => computeVideoCacheUsage()),

    syncVideoCacheMaxBytes(maxBytes) {
      const n = Math.floor(Number(maxBytes));
      if (Number.isFinite(n) && n > 0) currentMaxBytes = n;
    },

    setVideoCacheMaxBytes: (maxBytes) =>
      enqueue(async () => {
        const n = Math.floor(Number(maxBytes));
        if (Number.isFinite(n) && n > 0) currentMaxBytes = n;
        const { evictedIds, evictedArtifactKeys } = await evictVideoCacheByCursors({}, now());
        return { evictedPageIds: evictedIds, evictedArtifactKeys, usage: await computeVideoCacheUsage() };
      }),

    getQuizProgress: (id) =>
      enqueue(() => withTx(QUIZ_PROGRESS_IDB_STORE, "readonly", (tx) => readQuizProgress(tx, id))),

    patchQuizProgress: (id, patch) =>
      enqueue(() => withTx([CONVERSATION_META_IDB_STORE, QUIZ_PROGRESS_IDB_STORE], "readwrite", async (tx) => {
        if (!parseConversationId(id) || typeof patch?.messageId !== "string" || !patch.messageId ||
            typeof patch.card !== "string" || !/^quiz:\d+$/.test(patch.card)) throw new Error("自测题卡标识无效");
        const { messageId, card, answer } = patch;
        if (answer !== null && (typeof answer?.question !== "string" || !/^\d+:\d+$/.test(answer.question) ||
            !Array.isArray(answer.selected) || !answer.selected.every(i => Number.isInteger(i) && i >= 0 && i < 8) ||
            typeof answer.submitted !== "boolean" || typeof answer.revealedOnly !== "boolean")) {
          throw new Error("自测答案无效");
        }
        const meta = await idbReq(tx.objectStore(CONVERSATION_META_IDB_STORE).get(id));
        if (meta?.kind !== "chat") return;
        const previous = await readQuizProgress(tx, id);
        const next = previous.filter(row => row.messageId !== messageId || row.card !== card ||
          (answer && row.answer.question !== answer.question));
        if (answer && (answer.selected.length || answer.revealedOnly)) next.push({ messageId, card, answer });
        writeQuizProgress(tx, id, next);
      })),

    getGeneralSegmentAnchor: segmentId => enqueue(() =>
      isSingleSegment(segmentId) ? Promise.resolve(null) :
        withTx(GENERAL_SEGMENT_ANCHORS_IDB_STORE, "readonly", tx => readGeneralAnchor(tx, segmentId))
    ),
    readGeneralIndex: async keys => {
      scheduleIndexRefresh(false);
      if (indexScheduled) await indexScheduled;
      return withTx(GENERAL_SEARCH_INDEX_IDB_STORE, "readonly", tx => generalIndexStore(tx).read(keys));
    },
    readGeneralMessages: async query => {
      scheduleIndexRefresh(false);
      if (indexScheduled && "dirty" in query) await indexScheduled;
      return withTx([GENERAL_MESSAGES_IDB_STORE, GENERAL_PENDING_IDB_STORE], "readonly", tx => readGeneralMessages(tx, query));
    },
    repairGeneralIndex: sequences => enqueue(() => repairGeneralIndex(sequences)),

    getConversation: (id) =>
      enqueue(async () => {
        const cleanId = String(id || "").trim();
        if (!cleanId) return null;
        if (isGeneralMainStreamId(cleanId)) scheduleIndexRefresh(false);
        return withTx(CONV_STORES, "readonly", async (tx) => {
          const [metaRaw, bodyRaw] = await Promise.all([
            idbReq(tx.objectStore(CONVERSATION_META_IDB_STORE).get(cleanId)),
            idbReq(tx.objectStore(CONVERSATION_MESSAGES_IDB_STORE).get(cleanId))
          ]);
          const meta = normalizeConversationMetaRecord(metaRaw);
          return meta
            ? assembleConversationRecord(meta, await loadChatBody(tx, normalizeConversationMessagesRecord(bodyRaw)))
            : null;
        });
      }),

    listConversationMetas: () =>
      enqueue(() =>
        withTx(CONVERSATION_META_IDB_STORE, "readonly", async (tx) =>
          sortByUpdatedDesc(
            await collectCursor(tx.objectStore(CONVERSATION_META_IDB_STORE), undefined, normalizeConversationMetaRecord)
          )
        )
      ),

    searchConversationMessages: (ids, query) =>
      enqueue(async () => {
        const keys = cleanIdList(ids);
        if (!keys.length || !query.trim()) return [];
        return withTx(GENERAL_MESSAGES_IDB_STORE, "readonly", async (tx) => {
          const index = tx.objectStore(GENERAL_MESSAGES_IDB_STORE).index(GENERAL_SCOPE_INDEX);
          const hits = await Promise.all(keys.map(async key => {
            const id = parseConversationId(key);
            const matches: ConversationSearchHit[] = [];
            if (!id) return matches;
            await walkCursor(index, scopeRange(id), cursor => {
              const excerpt = findConversationExcerpt([cursor.value.message], query);
              if (!excerpt) return;
              matches.push({ id, excerpt });
              return false;
            });
            return matches;
          }));
          return hits.flat();
        });
      }),

    listConversations: () =>
      enqueue(() =>
        withTx(CONV_STORES, "readonly", async (tx) => {
          const metas = sortByUpdatedDesc(
            await collectCursor(tx.objectStore(CONVERSATION_META_IDB_STORE), undefined, normalizeConversationMetaRecord)
          );
          const msgStore = tx.objectStore(CONVERSATION_MESSAGES_IDB_STORE);
          return Promise.all(metas.map(async meta => {
            const body = normalizeConversationMessagesRecord(await idbReq(msgStore.get(meta.id)));
            return assembleConversationRecord(meta, await loadChatBody(tx, body));
          }));
        })
      ),

    countConversations: () =>
      enqueue(() =>
        withTx(CONVERSATION_META_IDB_STORE, "readonly", async (tx) => {
          const metas = await collectCursor(
            tx.objectStore(CONVERSATION_META_IDB_STORE),
            undefined,
            normalizeConversationMetaRecord
          );
          return metas.filter((m) => m.kind !== LIVE_TEXT_TOOL_HISTORY_KIND).length;
        })
      ),

    putConversation: (record) => putConversationsBatch(record && typeof record === "object" ? [record] : []),

    putConversationsMany: (records) => putConversationsBatch(Array.isArray(records) ? records : []),

    deleteConversations: (ids) =>
      enqueue(async () => {
        const cleanIds = cleanIdList(ids);
        if (cleanIds.length === 0) return [];
        const ts = now();
        await withTx(CONV_IMG_META_STORES, "readwrite", (tx) => deleteConvsAndImgsInTx(tx, cleanIds, ts));
        return cleanIds;
      }),

    clearAllConversations: () =>
      enqueue(() => {
        const ts = now();
        return withTx(CONV_IMG_META_STORES, "readwrite", async (tx) => (await clearConvsAndImgsInTx(tx, ts, false)).removedIds);
      }),

    pruneConversationsToLimit: (maxCount) =>
      enqueue(() => withTx(CONV_IMG_META_STORES, "readwrite", (tx) => pruneConvsInTx(tx, Math.floor(Number(maxCount)), now()))),

    upsertConversationAtomic: (input) =>
      enqueue(async () => {
        const append = isGeneralMainStreamId(input?.conversation?.id) && input.appendTurn?.messages.length
          ? input.appendTurn : undefined;
        const split = splitConversationRecord(append ? { ...input.conversation, messages: append.messages } : input?.conversation);
        if (!split) throw new Error("Invalid conversation record");
        const ts = now();
        const preparedImages = await prepareChatImages(input?.images, split.meta.id, ts);

        const activeImageIds = new Set<string>();
        if (!append && split.body.kind === "chat") {
          for (const msg of split.body.messages) {
            if (!isPlainObject(msg)) continue;
            for (const list of [msg.images, msg.attachments]) {
              if (!Array.isArray(list)) continue;
              for (const entry of list) {
                if (isPlainObject(entry) && typeof entry.idbRef === "string" && entry.idbRef.trim()) {
                  activeImageIds.add(entry.idbRef.trim());
                }
              }
            }
          }
        }

        const limit = Math.floor(Number(input?.maxCount ?? 0));
        return withTx(
          CONV_IMG_META_STORES,
          "readwrite",
          async (tx) => {
            const replacement = input.replaceSummaries !== undefined
              ? await planSummaryReplacement(tx, split.meta, split.body, input.replaceSummaries, limit)
              : null;

            const delta = append && split.body.kind === "chat"
              ? await appendGeneralTurn(tx, split.body, split.meta, append.replaceMessageId?.trim())
              : undefined;

            if (preparedImages.length > 0) {
              await mutateAttachmentsWithLedger(tx, ts, async (s, d) => {
                for (const img of preparedImages) {
                  if (delta && (img.conversationId !== split.meta.id ||
                    !await idbReq(tx.objectStore(GENERAL_REF_COUNTS_IDB_STORE).get(img.id)))) continue;
                  await putChatImgWithDelta(s, d, img, true);
                }
              });
            }

            if (split.body.kind === "chat") {
              await removeMessageAssets(tx, split.meta.id, ts, delta ?? { messages: split.body.messages, activeImageIds });
            }

            if (!delta) await putConversationRows(tx, split.meta, split.body, input.conversation.summaryAnchor === null);
            if (isGeneralMainStreamId(split.meta.id)) scheduleIndexRefresh(true);

            if (replacement) {
              if (replacement.length) await deleteConvsAndImgsInTx(tx, replacement, ts);
              return { summary: cloneValue(split.meta), prunedIds: replacement };
            }
            const prunedIds =
              split.meta.kind !== LIVE_TEXT_TOOL_HISTORY_KIND && Number.isFinite(limit) && limit > 0
                ? (await pruneConvsInTx(tx, limit, ts)).removedIds
                : [];

            return { summary: cloneValue(split.meta), prunedIds };
          }
        );
      }),

    upsertLiveTextToolItemAtomic: (input) =>
      enqueue(async () => {
        const record = normalizeLiveTextToolRecord(input?.record);
        const video = record?.video;
        if (!record || !video) return { summary: null };
        const id = `live:${video.bvid}:${video.cid}`;
        const cap = Math.max(1, Math.floor(Number(input?.maxRecordsPerVideo) || MAX_LIVE_TEXT_TOOL_RECORDS_PER_VIDEO));
        return withTx([CONVERSATION_META_IDB_STORE, CONVERSATION_MESSAGES_IDB_STORE], "readwrite", async (tx) => {
          const metaStore = tx.objectStore(CONVERSATION_META_IDB_STORE);
          const msgStore = tx.objectStore(CONVERSATION_MESSAGES_IDB_STORE);
          const [existingMetaRaw, existingBodyRaw] = await Promise.all([
            idbReq(metaStore.get(id)),
            idbReq(msgStore.get(id))
          ]);
          const existingMeta = normalizeConversationMetaRecord(existingMetaRaw);
          const current = existingMeta
            ? normalizeLiveTextToolHistoryEntry(
                assembleConversationRecord(existingMeta, normalizeConversationMessagesRecord(existingBodyRaw))
              )
            : null;
          const nextEntry = normalizeLiveTextToolHistoryEntry({
            ...(current || {}),
            id,
            kind: LIVE_TEXT_TOOL_HISTORY_KIND,
            title: video.title,
            contextTitle: video.title,
            contextUrl: video.url,
            contextRef: video,
            createdAt: current?.createdAt || record.startedAt,
            updatedAt: Math.max(Number(current?.updatedAt) || 0, record.endedAt || record.startedAt),
            messages: [],
            records: [record, ...(current?.records || []).filter((item) => item.callId !== record.callId)]
          });
          if (!nextEntry) return { summary: null };
          if (nextEntry.records.length > cap) {
            nextEntry.records = nextEntry.records.slice(0, cap);
          }
          const split = splitConversationRecord(nextEntry);
          if (!split) return { summary: null };
          metaStore.put(measuredConversationMeta(split.meta, split.body));
          msgStore.put(split.body);
          return { summary: cloneValue(split.meta) };
        });
      }),

    patchConversationSummaryAnchor: (input) =>
      enqueue(async () => {
        const cleanId = String(input?.id || "").trim();
        const nextAnchor = input?.summaryAnchor;
        const covered = Number(nextAnchor?.coveredMessageCount);
        if (!cleanId || !nextAnchor || typeof nextAnchor !== "object" || !Number.isInteger(covered) || covered <= 0) {
          return { updated: false };
        }
        return withTx(CONV_STORES, "readwrite", async (tx) => {
          const msgStore = tx.objectStore(CONVERSATION_MESSAGES_IDB_STORE);
          const rawBody: unknown = await idbReq(msgStore.get(cleanId));
          const bodyRaw = normalizeConversationMessagesRecord(rawBody);
          if (bodyRaw?.kind !== "chat") return { updated: false };
          const main = isGeneralMainStreamId(cleanId);
          const segmentId = main ? input.segmentId?.trim() : bodyRaw.segmentId;
          if (!segmentId || (main && isSingleSegment(segmentId))) return { updated: false };
          const messages = await segmentPrefix(tx, segmentId, covered);
          const prevAnchor = await readGeneralAnchor(tx, segmentId);
          const fail = (): PatchConversationSummaryAnchorResult => ({
            updated: false,
            ...(prevAnchor ? { summaryAnchor: cloneValue(prevAnchor) } : {})
          });
          const prevCount = Number(prevAnchor?.coveredMessageCount) || 0;
          if (covered <= prevCount || !isSummaryAnchorValidForMessages(messages, nextAnchor)) return fail();
          if ((main || nextAnchor.boundaryHash) &&
              !generalSegmentAnchor(messages, segmentId, nextAnchor)) return fail();
          if (Array.isArray(input.expectedCoveredMessageIds) && input.expectedCoveredMessageIds.length > 0) {
            if (input.expectedCoveredMessageIds.length !== covered) return fail();
            for (let i = 0; i < covered; i += 1) {
              const msg = messages[i];
              const actualId = isPlainObject(msg) && typeof msg.id === "string" ? msg.id : "";
              if (actualId !== input.expectedCoveredMessageIds[i]) return fail();
            }
          }
          if (typeof input.expectedBoundaryContent === "string") {
            const boundary = messages[covered - 1];
            const boundaryContent = isPlainObject(boundary) ? boundary.content : undefined;
            if (String(boundaryContent ?? "") !== input.expectedBoundaryContent) return fail();
          }
          const patched = cloneValue(nextAnchor);
          tx.objectStore(GENERAL_SEGMENT_ANCHORS_IDB_STORE).put({ segmentId, anchor: patched });
          return { updated: true, summaryAnchor: patched };
        });
      }),

    deleteConversationAtomic: (ids, segmentId) =>
      enqueue(async () => {
        const cleanIds = cleanIdList(ids);
        if (cleanIds.length === 0) return { removedIds: [], removedImageIds: [] };
        const ts = now();
        return withTx(CONV_IMG_META_STORES, "readwrite", async tx => {
          if (segmentId !== undefined) {
            const id = GENERAL_MAIN_STREAM_ID;
            if (cleanIds.length !== 1 || cleanIds[0] !== id || !segmentId.trim() || isSingleSegment(segmentId)) {
              throw new Error("聊天分段标识无效");
            }
            const meta = normalizeConversationMetaRecord(await idbReq(tx.objectStore(CONVERSATION_META_IDB_STORE).get(id)));
            const [first] = await segmentPrefix(tx, segmentId, 0);
            if (!meta || !first?.id) throw new Error("这段聊天已不存在，请刷新历史记录。");
            meta.updatedAt = ts;
            const delta = await appendGeneralTurn(tx, { id, kind: "chat", updatedAt: ts, messages: [] }, meta, first.id);
            await removeMessageAssets(tx, id, ts, delta);
            scheduleIndexRefresh(true);
            if (meta.messageCount) return { removedIds: [], removedImageIds: delta.stale };
            await deleteConvsAndImgsInTx(tx, cleanIds, ts);
            return { removedIds: cleanIds, removedImageIds: delta.stale };
          }
          return { removedIds: cleanIds, removedImageIds: await deleteConvsAndImgsInTx(tx, cleanIds, ts) };
        });
      }),

    clearConversationsAtomic: () =>
      enqueue(() => {
        const ts = now();
        return withTx(CONV_IMG_META_STORES, "readwrite", (tx) => clearConvsAndImgsInTx(tx, ts, true));
      }),

    migrateLegacyConversationsAtomic: (input) =>
      enqueue(async () => {
        const ts = now();
        const records = Array.isArray(input?.conversations) ? input.conversations : [];
        const failedInlineById = new Map<string, { mime: string; data: string }>();
        const preparedImages = await prepareChatImages(input?.images, "", ts, failedInlineById);

        return withTx(
          CONV_IMG_META_STORES,
          "readwrite",
          async (tx) => {
            const storeMeta = tx.objectStore(STORE_META_IDB_STORE);
            const existingFlag = await idbReq(storeMeta.get(CONVERSATIONS_V1_MIGRATED_META_KEY));
            if (existingFlag) {
              return { migrated: false, importedCount: 0 };
            }
            const metaStore = tx.objectStore(CONVERSATION_META_IDB_STORE);
            if (preparedImages.length > 0) {
              await mutateAttachmentsWithLedger(tx, ts, async (imgStore, d) => {
                for (const img of preparedImages) await putChatImgWithDelta(imgStore, d, img, false);
              });
            }
            let importedCount = 0;
            for (const rec of records) {
              const split = splitConversationRecord(rec);
              if (!split) continue;
              if (failedInlineById.size > 0 && split.body.kind === "chat") {
                for (const msg of split.body.messages) {
                  if (!isPlainObject(msg) || !Array.isArray(msg.images)) continue;
                  for (let i = 0; i < msg.images.length; i += 1) {
                    const entry = msg.images[i];
                    const ref = isPlainObject(entry) && typeof entry.idbRef === "string" ? entry.idbRef.trim() : "";
                    const fallback = ref ? failedInlineById.get(ref) : undefined;
                    if (fallback) msg.images[i] = { mime: fallback.mime, data: fallback.data };
                  }
                }
              }
              const existingMetaRaw: unknown = await idbReq(metaStore.get(split.meta.id));
              const existingMeta = normalizeConversationMetaRecord(existingMetaRaw);
              if (!existingMeta || split.meta.updatedAt > (Number(existingMeta.updatedAt) || 0)) {
                await putConversationRows(tx, split.meta, split.body);
                if (isGeneralMainStreamId(split.meta.id)) scheduleIndexRefresh(true);
                importedCount += 1;
              }
            }
            storeMeta.put({
              key: CONVERSATIONS_V1_MIGRATED_META_KEY,
              value: { version: 1, migratedAt: ts, importedCount }
            });
            return { migrated: true, importedCount };
          }
        );
      }),

    getNoteHighlights: (videoKey) =>
      enqueue(async () => {
        const key = String(videoKey || "").trim();
        if (!key) return null;
        return normalizeNoteHighlightBucket(
          await withTx(NOTE_HIGHLIGHTS_IDB_STORE, "readonly", (tx) => idbReq(tx.objectStore(NOTE_HIGHLIGHTS_IDB_STORE).get(key)))
        );
      }),

    putNoteHighlights: (record) =>
      enqueue(async () => {
        const norm = normalizeNoteHighlightBucket(record);
        if (!norm) return;
        await withTx(NOTE_HIGHLIGHTS_IDB_STORE, "readwrite", async (tx) => {
          tx.objectStore(NOTE_HIGHLIGHTS_IDB_STORE).put(norm);
        });
      }),

    putNoteHighlightsMany: (records, markMetaKey, markMetaValue) =>
      enqueue(async () => {
        const list = (Array.isArray(records) ? records : [])
          .map(normalizeNoteHighlightBucket)
          .filter((r): r is NoteHighlightBucketRecord => r !== null);
        const stores = markMetaKey ? [NOTE_HIGHLIGHTS_IDB_STORE, STORE_META_IDB_STORE] : [NOTE_HIGHLIGHTS_IDB_STORE];
        await withTx(stores, "readwrite", async (tx) => {
          const s = tx.objectStore(NOTE_HIGHLIGHTS_IDB_STORE);
          for (const rec of list) s.put(rec);
          if (markMetaKey) tx.objectStore(STORE_META_IDB_STORE).put({ key: markMetaKey, value: cloneValue(markMetaValue ?? true) });
        });
      }),

    deleteNoteHighlights: (videoKey) =>
      enqueue(async () => {
        const key = String(videoKey || "").trim();
        if (!key) return false;
        return withTx(NOTE_HIGHLIGHTS_IDB_STORE, "readwrite", async (tx) => {
          const s = tx.objectStore(NOTE_HIGHLIGHTS_IDB_STORE);
          const existed = Boolean(await idbReq(s.get(key)));
          if (existed) s.delete(key);
          return existed;
        });
      }),

    listNoteHighlights: () =>
      enqueue(() =>
        withTx(NOTE_HIGHLIGHTS_IDB_STORE, "readonly", async (tx) =>
          (await collectCursor(tx.objectStore(NOTE_HIGHLIGHTS_IDB_STORE), undefined, normalizeNoteHighlightBucket)).sort(
            (a, b) => b.updatedAt - a.updatedAt
          )
        )
      ),

    getNoteDraft: (draftKey) =>
      enqueue(async () => {
        const key = String(draftKey || "").trim();
        if (!key) return null;
        return normalizeNoteDraftRecord(
          await withTx(NOTE_DRAFTS_IDB_STORE, "readonly", (tx) => idbReq(tx.objectStore(NOTE_DRAFTS_IDB_STORE).get(key)))
        );
      }),

    putNoteDraft: (record) =>
      enqueue(async () => {
        const norm = normalizeNoteDraftRecord(record);
        if (!norm) return;
        await withTx(NOTE_DRAFTS_IDB_STORE, "readwrite", async (tx) => {
          tx.objectStore(NOTE_DRAFTS_IDB_STORE).put(norm);
        });
      }),

    deleteNoteDraft: (draftKey) =>
      enqueue(async () => {
        const key = String(draftKey || "").trim();
        if (!key) return false;
        return withTx(NOTE_DRAFTS_IDB_STORE, "readwrite", async (tx) => {
          const s = tx.objectStore(NOTE_DRAFTS_IDB_STORE);
          const existed = Boolean(await idbReq(s.get(key)));
          if (existed) s.delete(key);
          return existed;
        });
      }),

    listNoteDrafts: () =>
      enqueue(() =>
        withTx(NOTE_DRAFTS_IDB_STORE, "readonly", async (tx) =>
          (await collectCursor(tx.objectStore(NOTE_DRAFTS_IDB_STORE), undefined, normalizeNoteDraftRecord)).sort(
            (a, b) => b.updatedAt - a.updatedAt
          )
        )
      ),

    getStoreMeta: <T = unknown>(key: string) =>
      enqueue(async (): Promise<T | null> => {
        const cleanKey = String(key || "").trim();
        if (!cleanKey) return null;
        const raw: unknown = await withTx(STORE_META_IDB_STORE, "readonly", (tx) => idbReq(tx.objectStore(STORE_META_IDB_STORE).get(cleanKey)));
        if (!isPlainObject(raw)) return null;
        return ("value" in raw ? cloneValue(raw.value) : cloneValue(raw)) as T;
      }),

    putStoreMeta: (key, value) =>
      enqueue(async () => {
        const cleanKey = String(key || "").trim();
        if (!cleanKey) return;
        await withTx(STORE_META_IDB_STORE, "readwrite", async (tx) => {
          tx.objectStore(STORE_META_IDB_STORE).put({ key: cleanKey, value: cloneValue(value) });
        });
      }),

    deleteStoreMeta: (key) =>
      enqueue(async () => {
        const cleanKey = String(key || "").trim();
        if (!cleanKey) return;
        await withTx(STORE_META_IDB_STORE, "readwrite", async (tx) => {
          tx.objectStore(STORE_META_IDB_STORE).delete(cleanKey);
        });
      }),

    clearAll: () => {
      if (typeof __BILISCRIPT_TARGET__ !== "undefined") throw new Error("仅测试环境可重置数据库");
      writeInterceptor = null;
      currentMaxBytes = initialMaxBytes;
      return enqueue(async () => {
        const db = await openDb();
        const storesToClear = IDB_STORE_SCHEMAS.map(([name]) => name).filter((name) => db.objectStoreNames.contains(name));
        if (storesToClear.length === 0) return;
        const tx = openTx(db, storesToClear, "readwrite");
        for (const s of storesToClear) tx.objectStore(s).clear();
        if (db.objectStoreNames.contains(STORE_META_IDB_STORE)) {
          const ts = now();
          tx.objectStore(STORE_META_IDB_STORE).put(createEmptyLedger(ts));
          resetAttachmentLedger(tx, ts);
        }
        await idbTxDone(tx);
      });
    },

    setWriteInterceptorForTests(interceptor) {
      writeInterceptor = interceptor;
    }
  };
}

export const defaultSubtitleIdbStore = createSubtitleIdbStore({ useSharedMemoryBacking: true });
registerDefaultDirectSubtitleStore(defaultSubtitleIdbStore);

export async function readAiArtifactInBackground<T = unknown>(
  key: string,
  store: SubtitleIdbStore = defaultSubtitleIdbStore
): Promise<T | null> {
  return store.readAiArtifactPayloadRaw<T>(key);
}
