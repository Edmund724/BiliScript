import type { SubtitleBodyItem, SubtitleWord } from "../shared/video-dto.js";
import type { ChatToolCall, ThinkingBlock } from "../ai/types.js";
import { base64ToBytes, bytesToBase64 } from "../shared/bytes.js";
import {
  isTrackKey,
  isVideoKey,
  parseConversationId,
  parseVideoKey,
  type ConversationId,
  type TrackKey,
  type VideoKey
} from "../shared/brand.js";
import {
  LIVE_TEXT_TOOL_HISTORY_KIND,
  MAX_LIVE_TEXT_TOOL_RECORDS_PER_VIDEO,
  normalizeLiveTextToolHistoryEntry,
  normalizeLiveTextToolRecord
} from "../live/live-text-tool-history.js";
import type { LiveTextToolRecord, SettledLiveTextToolRecord } from "../live/live-text-tool-records.js";
import {
  normalizeSiteId,
  resolveVideoStorageKey,
  type SiteId,
  type VideoStorageKey
} from "../shared/site.js";
import {
  fromLegacyVideoStoragePair,
  isVideoRef,
  toVideoStorageIdentity,
  toVideoStorageKey,
  type VideoRef
} from "../shared/video-ref.js";
import { isAsrVariantSourceKey } from "./source-key.js";
import type { PersistedTextAttachmentEntry } from "../shared/text-attachments.js";

export const SUBTITLE_IDB_NAME = "biliscript-subtitle-store";
export const SUBTITLE_IDB_VERSION = 4;

export const SUBTITLE_IDB_STORE = "subtitle_pages";
export const SUBTITLE_IDB_LAST_USED_INDEX = "by_lastUsed";
export const SUBTITLE_IDB_BVID_INDEX = "by_bvid";

export const SUBTITLE_TRACKS_IDB_STORE = "subtitle_tracks";
export const SUBTITLE_TRACKS_INDEX_PAGE_ID = "by_pageId";

export const AI_ARTIFACTS_IDB_STORE = "ai_artifacts";
export const AI_ARTIFACTS_INDEX_FAMILY_BVID = "by_family_bvid";
export const AI_ARTIFACTS_INDEX_BVID = "by_bvid";
export const AI_ARTIFACTS_INDEX_LAST_USED = "by_lastUsedAt";

export const CHAT_IMAGES_IDB_STORE = "chat_images";
export const CHAT_IMAGES_INDEX_CONVERSATION_ID = "by_conversationId";
export const CHAT_IMAGES_INDEX_BVID = "by_bvid";

export const CONVERSATION_META_IDB_STORE = "conversation_meta";
export const CONVERSATION_META_INDEX_UPDATED_AT = "by_updatedAt";
export const CONVERSATION_META_INDEX_CONTEXT_KEY = "by_contextKey";
export const CONVERSATION_MESSAGES_IDB_STORE = "conversation_messages";

export const NOTE_HIGHLIGHTS_IDB_STORE = "note_highlights";
export const NOTE_HIGHLIGHTS_INDEX_UPDATED_AT = "by_updatedAt";

export const STORE_META_IDB_STORE = "store_meta";
export const VIDEO_CACHE_LEDGER_META_KEY = "video_cache_ledger";
export const CHAT_ATTACHMENTS_LEDGER_META_KEY = "chat_attachments_ledger";
export const LEGACY_LOCAL_MIGRATION_DONE_META_KEY = "biliscript_idb_v2_migration_done";
export const CONVERSATIONS_V1_MIGRATED_META_KEY = "conversations_v1_migrated";

const LEGACY_CONVERSATIONS_IDB_STORE = "conversations";
const LEGACY_AI_ARTIFACTS_INDEX_FAMILY_LAST_USED = "by_family_lastUsedAt";
const LEGACY_CHAT_IMAGES_INDEX_LAST_USED = "by_lastUsedAt";

export const DEFAULT_SUBTITLE_CACHE_MAX_ENTRIES = 100;
export const DEFAULT_SUBTITLE_CACHE_MAX_BYTES = 150 * 1024 * 1024;

export const AI_ARTIFACT_FAMILIES = [
  "biliscript_lvs_l1_index_",
  "biliscript_lvs_analysis_final_",
  "biliscript_lvs_analysis_",
  "biliscript_lvs_summary_"
] as const;

export type AiArtifactFamily = (typeof AI_ARTIFACT_FAMILIES)[number];

export const AI_ARTIFACT_FAMILY_KEEP_VIDEOS: Record<AiArtifactFamily, number> = {
  biliscript_lvs_l1_index_: 100,
  biliscript_lvs_analysis_final_: 100,
  biliscript_lvs_analysis_: 20,
  biliscript_lvs_summary_: 20
};

const AI_ARTIFACT_FAMILIES_BY_LENGTH: readonly AiArtifactFamily[] = [...AI_ARTIFACT_FAMILIES].sort(
  (a, b) => b.length - a.length
);

const AI_ARTIFACT_FAMILY_SET: ReadonlySet<string> = new Set(AI_ARTIFACT_FAMILIES);

export function isAiArtifactFamily(value: unknown): value is AiArtifactFamily {
  return typeof value === "string" && AI_ARTIFACT_FAMILY_SET.has(value);
}

function parseOptionalSite(site: unknown): SiteId | undefined {
  return site !== undefined && site !== null && String(site).trim() !== ""
    ? normalizeSiteId(site)
    : undefined;
}

export function inferStorageSite(bvid: unknown, cid?: unknown, site?: unknown): SiteId {
  const explicitSite = parseOptionalSite(site);
  if (explicitSite !== undefined) return explicitSite;
  const ref = fromLegacyVideoStoragePair({
    bvid: typeof bvid === "string" ? bvid : String(bvid ?? ""),
    cid: typeof cid === "number" || typeof cid === "string" ? cid : String(cid ?? "")
  });
  if (ref) {
    switch (ref.site) {
      case "youtube":
        return "youtube";
      case "bilibili":
        return "bilibili";
      default: {
        const _exhaustive: never = ref;
        return _exhaustive;
      }
    }
  }
  return "bilibili";
}

export function resolveVideoStorageIdentity(ref: VideoRef): VideoStorageKey;
export function resolveVideoStorageIdentity(bvid: unknown, cid?: unknown, site?: unknown): VideoStorageKey;
export function resolveVideoStorageIdentity(
  bvidOrRef: unknown,
  cid?: unknown,
  site?: unknown
): VideoStorageKey {
  if (isVideoRef(bvidOrRef)) {
    return toVideoStorageIdentity(bvidOrRef);
  }
  const cleanBvid = String(bvidOrRef ?? "").trim();
  const cleanCid = String(cid ?? "").trim();
  const explicitSite = parseOptionalSite(site);
  const ref = fromLegacyVideoStoragePair({
    bvid: cleanBvid,
    cid: cleanCid,
    ...(explicitSite !== undefined ? { site: explicitSite } : {})
  });
  if (ref) {
    return toVideoStorageIdentity(ref);
  }
  return resolveVideoStorageKey(explicitSite ?? "bilibili", cleanBvid, cleanCid);
}

export function parseAiArtifactKey(
  key: unknown
): { family: AiArtifactFamily; bvid: string; cid: string } | null {
  const raw = String(key ?? "");
  if (!raw) return null;
  const family = AI_ARTIFACT_FAMILIES_BY_LENGTH.find((prefix) => raw.startsWith(prefix));
  if (!family) return null;
  const rest = raw.slice(family.length);
  if (!rest) return null;
  const firstSep = rest.indexOf("_");
  const rawBvid = firstSep === -1 ? rest : rest.slice(0, firstSep);
  if (!rawBvid) return null;
  const secondSep = firstSep === -1 ? -1 : rest.indexOf("_", firstSep + 1);
  const rawCid =
    firstSep === -1
      ? ""
      : secondSep === -1
        ? rest.slice(firstSep + 1)
        : rest.slice(firstSep + 1, secondSep);
  const ref = fromLegacyVideoStoragePair({ bvid: rawBvid, cid: rawCid });
  if (ref) {
    const storage = toVideoStorageIdentity(ref);
    return { family, bvid: storage.bvid, cid: storage.cid };
  }
  return { family, bvid: rawBvid, cid: rawCid };
}

export type SubtitleTrackStorageKind = "manual-cc" | "bili-ai" | "youtube-auto" | "asr";
export type SubtitleTrackTier = "raw" | "segmented" | "translated";

export interface RawSubtitleTrackRecord {
  trackKey: string;
  lang?: string;
  kind?: SubtitleTrackStorageKind;
  items: SubtitleBodyItem[];
  updatedAt: number;
}

export interface SegmentedSubtitleTrackRecord {
  key: string;
  trackKey: string;
  segmentationSig: string;
  items: SubtitleBodyItem[];
  updatedAt: number;
}

export interface TranslatedSubtitleTrackRecord {
  key: string;
  sourceTrackKey: string;
  targetLang: string;
  translationSig: string;
  mode?: "boundary-v3" | "cc-json";
  items: SubtitleBodyItem[];
  updatedAt: number;
}

interface SubtitleTrackRowBase {
  trackId: string;
  pageId: string;
  key: string;
  estimatedBytes: number;
  updatedAt: number;
}

export type RawSubtitleTrackRow = SubtitleTrackRowBase & {
  tier: "raw";
  data: RawSubtitleTrackRecord;
};

export type SegmentedSubtitleTrackRow = SubtitleTrackRowBase & {
  tier: "segmented";
  data: SegmentedSubtitleTrackRecord;
};

export type TranslatedSubtitleTrackRow = SubtitleTrackRowBase & {
  tier: "translated";
  data: TranslatedSubtitleTrackRecord;
};

export type SubtitleTrackRow =
  | RawSubtitleTrackRow
  | SegmentedSubtitleTrackRow
  | TranslatedSubtitleTrackRow;

export interface SubtitlePageHeaderRecord {
  id: string;
  bvid: string;
  cid: string;
  trackIndex: Record<string, number>;
  estimatedBytes: number;
  createdAt: number;
  updatedAt: number;
  lastUsed: number;
}

export interface SubtitlePageRecord {
  id: string;
  bvid: string;
  cid: string;
  rawTracks: Record<string, RawSubtitleTrackRecord>;
  segmentedTracks: Record<string, SegmentedSubtitleTrackRecord>;
  translatedTracks: Record<string, TranslatedSubtitleTrackRecord>;
  estimatedBytes: number;
  createdAt: number;
  updatedAt: number;
  lastUsed: number;
}

export interface AiArtifactRecord<TPayload = unknown> {
  key: string;
  family: AiArtifactFamily;
  bvid: string;
  cid: string;
  payload: TPayload;
  estimatedBytes: number;
  createdAt: number;
  updatedAt: number;
  lastUsedAt: number;
}

export type ChatAttachmentKind = "image" | "text";

export interface StoredChatImageRecord {
  id: string;
  conversationId: string;
  bvid: string;
  mime: string;
  name?: string;
  kind?: ChatAttachmentKind;
  blob: Blob;
  byteLength: number;
  createdAt: number;
  updatedAt: number;
}

export interface ChatImageRecord {
  id: string;
  conversationId: string;
  bvid: string;
  mime: string;
  name?: string;
  kind?: ChatAttachmentKind;
  data: string;
  blob?: Blob;
  byteLength: number;
  estimatedBytes: number;
  createdAt: number;
  updatedAt: number;
}

export interface PutChatImageInput {
  id: string;
  conversationId: string;
  videoRef?: VideoRef;
  bvid?: string;
  cid?: string;
  site?: SiteId;
  mime: string;
  name?: string;
  kind?: ChatAttachmentKind;
  data?: string;
  dataUrl?: string;
  blob?: Blob;
  createdAt?: number;
  updatedAt?: number;
  lastUsedAt?: number;
}

export interface ChatAttachmentsUsage {
  totalBytes: number;
  imageBytes: number;
  textBytes: number;
  totalCount: number;
  imageCount: number;
  textCount: number;
}

export interface ChatAttachmentsLedgerRecord extends ChatAttachmentsUsage {
  key: typeof CHAT_ATTACHMENTS_LEDGER_META_KEY;
  updatedAt: number;
}

export type ChatImageWriteResult =
  | {
      ok: true;
      evictedIds: string[];
      estimatedBytes?: number;
    }
  | {
      ok: false;
      evictedIds: string[];
      error: Error;
    };

export interface PruneChatImagesInput {
  validConversationIds: readonly string[];
  keepImageIds?: readonly string[];
}

export interface PutRawTrackInput {
  videoRef?: VideoRef;
  bvid: string;
  cid: string;
  site?: SiteId;
  trackKey: string;
  lang?: string;
  kind?: SubtitleTrackStorageKind;
  items: readonly SubtitleBodyItem[];
}

export interface PutSegmentedTrackInput {
  videoRef?: VideoRef;
  bvid: string;
  cid: string;
  site?: SiteId;
  trackKey: string;
  segmentationSig: string;
  items: readonly SubtitleBodyItem[];
}

export interface UpsertTranslatedTrackInput {
  videoRef?: VideoRef;
  bvid: string;
  cid: string;
  site?: SiteId;
  sourceTrackKey: string;
  targetLang: string;
  translationSig: string;
  mode?: "boundary-v3" | "cc-json";
  items: readonly SubtitleBodyItem[];
  replaceRange?: { from: number; to: number };
}

export interface DeleteTrackEntryInput {
  videoRef?: VideoRef;
  bvid: string;
  cid: string;
  site?: SiteId;
  tier: "rawTracks" | "segmentedTracks" | "translatedTracks";
  key: string;
}

export interface PutAiArtifactInput<TPayload = unknown> {
  key: string;
  family?: AiArtifactFamily;
  videoRef?: VideoRef;
  bvid?: string;
  cid?: string;
  site?: SiteId;
  payload: TPayload;
  createdAt?: number;
  updatedAt?: number;
  lastUsedAt?: number;
}

export type SubtitleStoreWriteResult =
  | {
      ok: true;
      evictedIds: string[];
      evictedArtifactKeys?: string[];
      estimatedBytes?: number;
    }
  | {
      ok: false;
      evictedIds: string[];
      error: Error;
    };

export type AiArtifactWriteResult =
  | {
      ok: true;
      evictedKeys: string[];
      estimatedBytes?: number;
    }
  | {
      ok: false;
      evictedKeys: string[];
      error: Error;
    };

export interface ClearVideoResult {
  removedPageIds: string[];
  removedArtifactKeys: string[];
}

export interface SubtitleStoreWriteContext {
  op: "put-raw" | "put-segmented" | "upsert-translated" | "put-ai-artifact" | "put-chat-image";
  pageId: string;
  bvid: string;
  cid: string;
  trackKey: string;
  family?: AiArtifactFamily;
  key?: string;
  conversationId?: string;
}

export type SubtitleStoreWriteInterceptor = (ctx: SubtitleStoreWriteContext) => Promise<void> | void;

export interface VideoCacheUsage {
  totalBytes: number;
  subtitleBytes: number;
  artifactBytes: number;
  subtitlePageCount: number;
  artifactCount: number;
  maxBytes: number;
}

export interface VideoCacheLedgerRecord {
  key: typeof VIDEO_CACHE_LEDGER_META_KEY;
  totalBytes: number;
  subtitleBytes: number;
  artifactBytes: number;
  pageCount: number;
  artifactCount: number;
  updatedAt: number;
}

export interface VideoCacheLimitUpdateResult {
  evictedPageIds: string[];
  evictedArtifactKeys: string[];
  usage: VideoCacheUsage;
}

export interface ConversationMetaRecord {
  id: ConversationId;
  kind: "chat" | "live-text-tool";
  contextKey: string;
  site?: SiteId;
  bvid?: string;
  cid?: string;
  aid?: string;
  title: string;
  contextTitle: string;
  contextUrl: string;
  isVideoContext: boolean;
  contextRef: unknown;
  createdAt: number;
  updatedAt: number;
  messageCount: number;
  recordCount: number;
  hasImages: boolean;
  transcriptMode?: "full" | "hybrid";
}

export interface ConversationSummaryAnchor {
  coveredMessageCount: number;
  text?: string;
  summaryText?: string;
  upToIndex?: number;
  updatedAt?: number;
  coveredMessageIds?: string[];
  boundaryHash?: string;
}

export interface PersistedConversationImageEntry {
  mime: string;
  data?: string;
  idbRef?: string;
}

export interface PersistedConversationMessage {
  id?: string;
  role: string;
  content?: string;
  contextKey?: string;
  name?: string;
  tool_call_id?: string;
  tool_calls?: ChatToolCall[];
  images?: PersistedConversationImageEntry[];
  attachments?: PersistedTextAttachmentEntry[];
  thinking?: string;
  thinkingBlocks?: ThinkingBlock[];
  thoughtSignature?: string;
  stopped?: boolean;
}

export type ConversationMessagesRecord =
  | {
      id: ConversationId;
      kind: "chat";
      messages: PersistedConversationMessage[];
      summaryAnchor?: ConversationSummaryAnchor;
      updatedAt: number;
    }
  | {
      id: ConversationId;
      kind: "live-text-tool";
      records: SettledLiveTextToolRecord[];
      updatedAt: number;
    };

export interface PersistedConversationRecord {
  id: string;
  kind?: "chat" | "live-text-tool";
  contextKey?: string;
  site?: SiteId;
  bvid?: string;
  cid?: string;
  aid?: string;
  title?: string;
  contextTitle?: string;
  contextUrl?: string;
  isVideoContext?: boolean;
  contextRef?: unknown;
  createdAt?: number;
  updatedAt: number;
  messageCount?: number;
  recordCount?: number;
  hasImages?: boolean;
  transcriptMode?: "full" | "hybrid";
  messages?: PersistedConversationMessage[];
  records?: SettledLiveTextToolRecord[];
  summaryAnchor?: ConversationSummaryAnchor | null;
}

export interface PruneConversationsResult {
  removedIds: string[];
  keptCount: number;
}

export interface UpsertConversationAtomicInput {
  conversation: PersistedConversationRecord;
  images?: readonly PutChatImageInput[];
  maxCount?: number;
}

export interface UpsertConversationAtomicResult {
  summary: ConversationMetaRecord;
  prunedIds: string[];
}

export interface UpsertLiveTextToolItemAtomicInput {
  record: LiveTextToolRecord;
  maxRecordsPerVideo?: number;
}

export interface UpsertLiveTextToolItemAtomicResult {
  summary: ConversationMetaRecord | null;
}

export interface PatchConversationSummaryAnchorInput {
  id: string;
  summaryAnchor: ConversationSummaryAnchor;
  expectedCoveredMessageIds?: readonly string[];
  expectedBoundaryContent?: string;
}

export type PatchConversationSummaryAnchorResult =
  | {
      updated: true;
      summaryAnchor: ConversationSummaryAnchor;
    }
  | {
      updated: false;
      summaryAnchor?: ConversationSummaryAnchor;
    };

export interface DeleteConversationAtomicResult {
  removedIds: string[];
  removedImageIds: string[];
}

export interface MigrateLegacyConversationsInput {
  conversations: readonly PersistedConversationRecord[];
  images?: readonly PutChatImageInput[];
}

export interface MigrateLegacyConversationsResult {
  migrated: boolean;
  importedCount: number;
}

export interface NoteHighlightRecordItem {
  id: string;
  text: string;
  from: number | null;
  source: "subtitle" | "overview";
  subtitleIndex?: number;
  createdAt: number;
}

export interface NoteHighlightBucketRecord {
  videoKey: VideoKey;
  site: SiteId;
  bvid: string;
  updatedAt: number;
  items: NoteHighlightRecordItem[];
}

export interface StoreMetaRecord<T = unknown> {
  key: string;
  value?: T;
  [k: string]: unknown;
}

export interface SubtitleIdbStoreOptions {
  indexedDB?: IDBFactory | null;
  dbName?: string;
  maxEntries?: number;
  maxBytes?: number;
  aiArtifactKeepVideos?: Partial<Record<AiArtifactFamily, number>>;
  now?: () => number;
  useSharedMemoryBacking?: boolean;
}

export interface SubtitleIdbStore {
  getPageRecord(bvid: string, cid: string, site?: SiteId): Promise<SubtitlePageRecord | null>;
  listPageRecords(): Promise<SubtitlePageRecord[]>;
  getRawTrack(bvid: string, cid: string, trackKey: string, site?: SiteId): Promise<SubtitleBodyItem[] | null>;
  putRawTrack(input: PutRawTrackInput): Promise<SubtitleStoreWriteResult>;
  getSegmentedTrack(bvid: string, cid: string, trackKey: string, segmentationSig: string, site?: SiteId): Promise<SubtitleBodyItem[] | null>;
  putSegmentedTrack(input: PutSegmentedTrackInput): Promise<SubtitleStoreWriteResult>;
  getTranslatedTrack(bvid: string, cid: string, sourceTrackKey: string, targetLang: string, translationSig?: string, site?: SiteId): Promise<SubtitleBodyItem[] | null>;
  upsertTranslatedTrack(input: UpsertTranslatedTrackInput): Promise<SubtitleStoreWriteResult>;
  deleteTrackEntry(input: DeleteTrackEntryInput): Promise<boolean>;
  pruneAsrVariants(args: { bvid: string; cid: string; keepTrackKey?: string; site?: SiteId }): Promise<string[]>;
  clearTranslatedTracksForPage(args: { bvid: string; cid: string; sourceTrackKey?: string; site?: SiteId }): Promise<string[]>;

  getAiArtifact<TPayload = unknown>(key: string): Promise<AiArtifactRecord<TPayload> | null>;
  readAiArtifactPayloadRaw<TPayload = unknown>(key: string): Promise<TPayload | null>;
  getAiArtifactsMany<TPayload = unknown>(keys: string[]): Promise<Array<AiArtifactRecord<TPayload> | null>>;
  putAiArtifact<TPayload = unknown>(input: PutAiArtifactInput<TPayload>): Promise<AiArtifactWriteResult>;
  deleteAiArtifact(key: string): Promise<boolean>;
  listAiArtifactsByFamilyBvid(family: AiArtifactFamily, bvid: string, keyPrefix?: string, site?: SiteId): Promise<AiArtifactRecord[]>;
  listAiArtifactsByBvid(bvid: string, site?: SiteId): Promise<AiArtifactRecord[]>;
  listAllAiArtifacts(): Promise<AiArtifactRecord[]>;
  clearVideo(bvid: string, cid?: string, site?: SiteId): Promise<ClearVideoResult>;

  getChatImage(id: string): Promise<ChatImageRecord | null>;
  getChatImagesMany(ids: string[]): Promise<Array<ChatImageRecord | null>>;
  putChatImage(input: PutChatImageInput): Promise<ChatImageWriteResult>;
  deleteChatImages(ids: string[]): Promise<string[]>;
  deleteChatImagesByConversationIds(conversationIds: string[]): Promise<string[]>;
  pruneChatImages(input: PruneChatImagesInput): Promise<string[]>;
  clearAllChatImages(): Promise<string[]>;
  listChatImagesByConversationId(conversationId: string): Promise<ChatImageRecord[]>;
  listAllChatImages(): Promise<ChatImageRecord[]>;
  getChatAttachmentsUsage(): Promise<ChatAttachmentsUsage>;

  getVideoCacheUsage(): Promise<VideoCacheUsage>;
  syncVideoCacheMaxBytes(maxBytes: number): void;
  setVideoCacheMaxBytes(maxBytes: number): Promise<VideoCacheLimitUpdateResult>;

  getConversation(id: string): Promise<PersistedConversationRecord | null>;
  listConversationMetas(): Promise<ConversationMetaRecord[]>;
  listConversations(): Promise<PersistedConversationRecord[]>;
  countConversations(): Promise<number>;
  putConversation(record: PersistedConversationRecord): Promise<void>;
  putConversationsMany(records: PersistedConversationRecord[]): Promise<void>;
  deleteConversations(ids: string[]): Promise<string[]>;
  clearAllConversations(): Promise<string[]>;
  pruneConversationsToLimit(maxCount: number): Promise<PruneConversationsResult>;
  upsertConversationAtomic(input: UpsertConversationAtomicInput): Promise<UpsertConversationAtomicResult>;
  upsertLiveTextToolItemAtomic(input: UpsertLiveTextToolItemAtomicInput): Promise<UpsertLiveTextToolItemAtomicResult>;
  patchConversationSummaryAnchor(input: PatchConversationSummaryAnchorInput): Promise<PatchConversationSummaryAnchorResult>;
  deleteConversationAtomic(ids: string[]): Promise<DeleteConversationAtomicResult>;
  clearConversationsAtomic(): Promise<DeleteConversationAtomicResult>;
  migrateLegacyConversationsAtomic(input: MigrateLegacyConversationsInput): Promise<MigrateLegacyConversationsResult>;

  getNoteHighlights(videoKey: string): Promise<NoteHighlightBucketRecord | null>;
  putNoteHighlights(record: NoteHighlightBucketRecord): Promise<void>;
  putNoteHighlightsMany(records: readonly NoteHighlightBucketRecord[], markMetaKey?: string, markMetaValue?: unknown): Promise<void>;
  deleteNoteHighlights(videoKey: string): Promise<boolean>;
  listNoteHighlights(): Promise<NoteHighlightBucketRecord[]>;

  getStoreMeta<T = unknown>(key: string): Promise<T | null>;
  putStoreMeta<T = unknown>(key: string, value: T): Promise<void>;
  deleteStoreMeta(key: string): Promise<void>;

  clearAll(): Promise<void>;
  setWriteInterceptorForTests(interceptor: SubtitleStoreWriteInterceptor | null): void;
}

const textEncoder = typeof TextEncoder !== "undefined" ? new TextEncoder() : null;
declare const DEFAULT_MEMORY_BACKING_KEY: unique symbol;
const DEFAULT_MEMORY_BACKING_SYMBOL: typeof DEFAULT_MEMORY_BACKING_KEY = Symbol.for(
  "biliscript.defaultSubtitleIdbMemoryBacking"
) as typeof DEFAULT_MEMORY_BACKING_KEY;

export function buildSubtitlePageId(ref: VideoRef): VideoKey;
export function buildSubtitlePageId(bvid: string, cid: string, site?: SiteId): VideoKey | "";
export function buildSubtitlePageId(
  bvidOrRef: string | VideoRef,
  cid: string = "",
  site?: SiteId
): VideoKey | "" {
  if (isVideoRef(bvidOrRef)) {
    return toVideoStorageKey(bvidOrRef);
  }
  const ref = fromLegacyVideoStoragePair({ bvid: bvidOrRef, cid, site });
  if (ref) {
    return toVideoStorageKey(ref);
  }
  const resolved = resolveVideoStorageIdentity(bvidOrRef, cid, site);
  const pageId = resolved.bvid && resolved.cid ? `${resolved.bvid}:${resolved.cid}` : "";
  return isVideoKey(pageId) ? pageId : "";
}

export function buildSubtitleTrackId(pageId: string, tier: SubtitleTrackTier, trackKey: string): TrackKey {
  const trackId = `${pageId}::${tier}::${trackKey}`;
  if (!isTrackKey(trackId)) {
    throw new Error("Invalid subtitle track id");
  }
  return trackId;
}

export function buildSegmentedTrackMapKey(trackKey: string, segmentationSig: string): TrackKey {
  const key = `${String(trackKey || "").trim()}:${String(segmentationSig || "").trim()}`;
  if (!isTrackKey(key)) {
    throw new Error("Invalid segmented track map key");
  }
  return key;
}

export function buildTranslatedTrackMapKey(
  sourceTrackKey: string,
  targetLang: string,
  translationSig: string
): TrackKey {
  const key = `${String(sourceTrackKey || "").trim()}->${String(targetLang || "").trim()}:${String(translationSig || "").trim()}`;
  if (!isTrackKey(key)) {
    throw new Error("Invalid translated track map key");
  }
  return key;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

export function sanitizeMonolingualItems(items: readonly unknown[]): SubtitleBodyItem[] {
  if (!Array.isArray(items)) return [];
  const result: SubtitleBodyItem[] = [];
  for (const raw of items) {
    if (!isPlainObject(raw)) continue;
    const content = String(raw.content ?? "").trim();
    if (!content) continue;
    const from = Number(raw.from) || 0;
    const to = Number(raw.to) || from;
    const item: SubtitleBodyItem = {
      from: Number.isFinite(from) ? from : 0,
      to: Number.isFinite(to) ? to : 0,
      content
    };
    if (Array.isArray(raw.words) && raw.words.length > 0) {
      const words: SubtitleWord[] = [];
      for (const rw of raw.words) {
        if (!isPlainObject(rw)) continue;
        const out: SubtitleWord = {};
        if (typeof rw.word === "string") out.word = rw.word;
        if (typeof rw.text === "string") out.text = rw.text;
        if (isFiniteNumber(rw.start)) out.start = rw.start;
        if (isFiniteNumber(rw.end)) out.end = rw.end;
        if (isFiniteNumber(rw.startMs)) out.startMs = rw.startMs;
        if (isFiniteNumber(rw.endMs)) out.endMs = rw.endMs;
        words.push(out);
      }
      if (words.length > 0) item.words = words;
    }
    result.push(item);
  }
  return result;
}

export function sanitizeTranslatedItems(items: readonly unknown[]): SubtitleBodyItem[] {
  if (!Array.isArray(items)) return [];
  const result: SubtitleBodyItem[] = [];
  for (const raw of items) {
    if (!isPlainObject(raw)) continue;
    const from = Number(raw.from);
    const to = Number(raw.to);
    const content = String(raw.content ?? "").trim();
    if (!Number.isFinite(from) || !Number.isFinite(to) || to <= from || !content) continue;
    result.push({ from, to, content });
  }
  return result.sort((a, b) => a.from - b.from || a.to - b.to);
}

export function mergeTranslatedItems(
  existing: readonly SubtitleBodyItem[],
  incoming: readonly unknown[],
  replaceRange?: { from: number; to: number }
): SubtitleBodyItem[] {
  const cleanIncoming = sanitizeTranslatedItems(incoming);
  if (cleanIncoming.length === 0 && !replaceRange) return sanitizeTranslatedItems(existing);
  const base = sanitizeTranslatedItems(existing).filter((item) =>
    replaceRange ? item.from < replaceRange.from || item.from >= replaceRange.to : true
  );
  const bySpan = new Map<string, SubtitleBodyItem>();
  for (const item of base) bySpan.set(`${item.from.toFixed(3)}:${item.to.toFixed(3)}`, item);
  for (const item of cleanIncoming) bySpan.set(`${item.from.toFixed(3)}:${item.to.toFixed(3)}`, item);
  return Array.from(bySpan.values()).sort((a, b) => a.from - b.from || a.to - b.to);
}

function isBlobLike(value: unknown): value is Blob {
  if (!value || typeof value !== "object") return false;
  if (typeof Blob !== "undefined" && value instanceof Blob) return true;
  const tag = Object.prototype.toString.call(value);
  return (
    (tag === "[object Blob]" || tag === "[object File]") &&
    "size" in value &&
    typeof value.size === "number"
  );
}

function estimateJsonBytes(value: unknown): number {
  if (value instanceof ArrayBuffer) return value.byteLength;
  if (ArrayBuffer.isView(value)) return value.byteLength;
  if (isBlobLike(value)) return value.size;
  const json = JSON.stringify(value) ?? "";
  return textEncoder ? textEncoder.encode(json).byteLength : json.length * 2;
}

const estimateRecordBytes = (record: object): number => estimateJsonBytes({ ...record, estimatedBytes: 0 });
export const estimateSubtitleRecordBytes = (record: SubtitlePageRecord): number => estimateRecordBytes(record);
export const estimateAiArtifactRecordBytes = (record: AiArtifactRecord): number => {
  const { payload, ...meta } = record;
  return estimateRecordBytes(meta) + estimateJsonBytes(payload);
};
export const estimateChatImageRecordBytes = (record: { blob?: Blob; byteLength?: number; data?: string }): number => {
  if (record.blob && typeof record.blob.size === "number") return record.blob.size;
  if (typeof record.byteLength === "number" && record.byteLength > 0) return record.byteLength;
  return typeof record.data === "string" ? Math.ceil((record.data.length * 3) / 4) : 0;
};

function estimatePageHeaderBytes(header: SubtitlePageHeaderRecord): number {
  let trackTotal = 0;
  for (const bytes of Object.values(header.trackIndex)) trackTotal += Number(bytes) || 0;
  const { trackIndex: _idx, ...slim } = header;
  return estimateRecordBytes(slim) + trackTotal;
}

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

export function chatImageDataUrlToParts(input: string, fallbackMime = ""): { mime: string; data: string } {
  const trimmed = String(input || "").trim();
  if (trimmed.startsWith("data:")) {
    const comma = trimmed.indexOf(",");
    if (comma !== -1) {
      const mime = (trimmed.slice(5, comma).split(";")[0] ?? "").trim() || fallbackMime;
      return { mime, data: trimmed.slice(comma + 1) };
    }
  }
  return { mime: fallbackMime, data: trimmed };
}

export function chatImageToDataUrl(mime: string, base64Data: string): string {
  return `data:${mime};base64,${base64Data}`;
}

export function base64ToChatImageBlob(dataOrDataUrl: string, mime: string): Blob {
  const parts = chatImageDataUrlToParts(dataOrDataUrl, mime);
  const resolvedMime = parts.mime || mime || "application/octet-stream";
  let bytes: Uint8Array;
  try {
    bytes = base64ToBytes(parts.data);
  } catch {
    bytes = textEncoder ? textEncoder.encode(parts.data) : new Uint8Array(0);
  }
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return new Blob([copy.buffer], { type: resolvedMime });
}

export async function chatImageBlobToBase64(blob: Blob): Promise<string> {
  if (typeof blob.arrayBuffer === "function") {
    return bytesToBase64(new Uint8Array(await blob.arrayBuffer()));
  }
  if (typeof FileReader !== "undefined") {
    const buf = await new Promise<ArrayBuffer>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => {
        if (reader.result instanceof ArrayBuffer) {
          resolve(reader.result);
        } else {
          reject(new Error("Failed to read Blob"));
        }
      };
      reader.onerror = () => reject(reader.error ?? new Error("Failed to read Blob"));
      reader.readAsArrayBuffer(blob);
    });
    return bytesToBase64(new Uint8Array(buf));
  }
  return "";
}

function createEmptyLedger(ts: number): VideoCacheLedgerRecord {
  return {
    key: VIDEO_CACHE_LEDGER_META_KEY,
    totalBytes: 0,
    subtitleBytes: 0,
    artifactBytes: 0,
    pageCount: 0,
    artifactCount: 0,
    updatedAt: ts
  };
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

function inferChatAttachmentKind(record: { id?: unknown; kind?: unknown }): ChatAttachmentKind {
  return record.kind === "text" || record.kind === "image"
    ? record.kind
    : String(record.id || "").trim().startsWith("txt_")
      ? "text"
      : "image";
}

function buildChatAttachmentsLedger(
  imageBytes: number,
  textBytes: number,
  imageCount: number,
  textCount: number,
  ts: number
): ChatAttachmentsLedgerRecord {
  const ib = Math.max(0, imageBytes);
  const tb = Math.max(0, textBytes);
  const ic = Math.max(0, Math.floor(imageCount));
  const tc = Math.max(0, Math.floor(textCount));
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
    Number(raw.imageBytes) || 0,
    Number(raw.textBytes) || 0,
    Number(raw.imageCount) || 0,
    Number(raw.textCount) || 0,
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
  const header: SubtitlePageHeaderRecord = {
    id,
    bvid,
    cid,
    trackIndex,
    estimatedBytes: Math.max(0, Number(raw.estimatedBytes) || 0),
    createdAt: Number(raw.createdAt) || 0,
    updatedAt: Number(raw.updatedAt) || 0,
    lastUsed: Number(raw.lastUsed) || 0
  };
  if (header.estimatedBytes <= 0) header.estimatedBytes = estimatePageHeaderBytes(header);
  return header;
}

function isSubtitleTrackStorageKind(value: unknown): value is SubtitleTrackStorageKind {
  return value === "manual-cc" || value === "bili-ai" || value === "youtube-auto" || value === "asr";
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

const KNOWN_CONVERSATION_META_KEYS = new Set([
  "id",
  "kind",
  "contextKey",
  "site",
  "bvid",
  "cid",
  "aid",
  "title",
  "contextTitle",
  "contextUrl",
  "isVideoContext",
  "contextRef",
  "createdAt",
  "updatedAt",
  "messageCount",
  "recordCount",
  "hasImages",
  "transcriptMode"
]);

function normalizeConversationMetaRecord(raw: unknown): ConversationMetaRecord | null {
  if (!isPlainObject(raw)) return null;
  const id = parseConversationId(raw.id);
  if (!id || (raw.kind !== "chat" && raw.kind !== "live-text-tool")) return null;
  const rest: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(raw)) {
    if (!KNOWN_CONVERSATION_META_KEYS.has(k)) rest[k] = v;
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
    return {
      id,
      kind: "chat",
      messages: raw.messages,
      ...(summaryAnchor ? { summaryAnchor } : {}),
      updatedAt: raw.updatedAt
    };
  }
  return null;
}

async function hydrateChatImageRecord(stored: StoredChatImageRecord | null): Promise<ChatImageRecord | null> {
  if (!stored) return null;
  const data = await chatImageBlobToBase64(stored.blob);
  if (!data) return null;
  return {
    id: stored.id,
    conversationId: stored.conversationId,
    bvid: stored.bvid,
    mime: stored.mime,
    ...(stored.name !== undefined ? { name: stored.name } : {}),
    ...(stored.kind !== undefined ? { kind: stored.kind } : {}),
    data,
    blob: stored.blob,
    byteLength: stored.byteLength,
    estimatedBytes: stored.byteLength,
    createdAt: stored.createdAt,
    updatedAt: stored.updatedAt
  };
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
    if (k !== "messages" && k !== "records" && k !== "summaryAnchor") rest[k] = v;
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
  const body: ConversationMessagesRecord = isLive
    ? { id, kind: "live-text-tool", records: rawRecords, updatedAt }
    : {
        id,
        kind: "chat",
        messages: rawMessages,
        ...(summaryAnchor ? { summaryAnchor } : {}),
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

interface MemStoreState {
  keyPath: string;
  records: Map<string, Record<string, unknown>>;
  indexes: Map<string, string | string[]>;
}

interface MemDbState {
  version: number;
  stores: Map<string, MemStoreState>;
}

type SubtitleIdbMemoryGlobal = typeof globalThis & {
  [DEFAULT_MEMORY_BACKING_SYMBOL]?: Map<string, MemDbState>;
};

function getSharedMemoryDbs(): Map<string, MemDbState> {
  const globals = globalThis as SubtitleIdbMemoryGlobal;
  let dbs = globals[DEFAULT_MEMORY_BACKING_SYMBOL];
  if (!dbs) {
    dbs = new Map();
    globals[DEFAULT_MEMORY_BACKING_SYMBOL] = dbs;
  }
  return dbs;
}

export function clearSharedMemoryNoteHighlightsForTests(): void {
  const dbs = (globalThis as SubtitleIdbMemoryGlobal)[DEFAULT_MEMORY_BACKING_SYMBOL];
  if (!dbs) return;
  for (const db of dbs.values()) {
    db.stores.get(NOTE_HIGHLIGHTS_IDB_STORE)?.records.clear();
    db.stores.get(STORE_META_IDB_STORE)?.records.delete("note_highlights_migrated_v1");
  }
}

export function clearSharedMemoryDbsForTests(): void {
  const dbs = (globalThis as SubtitleIdbMemoryGlobal)[DEFAULT_MEMORY_BACKING_SYMBOL];
  if (!dbs) return;
  for (const db of dbs.values()) {
    for (const st of db.stores.values()) st.records.clear();
    const meta = db.stores.get(STORE_META_IDB_STORE);
    if (meta) meta.records.set(VIDEO_CACHE_LEDGER_META_KEY, createEmptyLedger(Date.now()) as unknown as Record<string, unknown>);
  }
}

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
    const cursorOf = (kp: string | string[], query: unknown, keyOnly: boolean) => {
      const r: Record<string, unknown> = { result: null, error: null, onsuccess: null, onerror: null };
      const list = Array.from(st.records.entries())
        .map(([pk, rec]) => ({ pk, ik: keyOf(rec, kp) }))
        .filter((e) => matchKey(e.ik, query))
        .sort((a, b) => cmpKeys(a.ik, b.ik) || cmpKeys(a.pk, b.pk));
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
          openCursor: (q?: unknown) => cursorOf(kp, q, false),
          openKeyCursor: (q?: unknown) => cursorOf(kp, q, true)
        } as unknown as IDBIndex;
      },
      get: (k: IDBValidKey) => reqOf(() => { const h = st.records.get(String(k)); return h === undefined ? undefined : cloneValue(h); }),
      count: () => reqOf(() => st.records.size),
      put: (v: Record<string, unknown>) => reqOf(() => { const pk = String(v[st.keyPath]); st.records.set(pk, cloneValue(v)); return pk; }),
      delete: (k: IDBValidKey) => reqOf(() => { st.records.delete(String(k)); }),
      clear: () => reqOf(() => { st.records.clear(); }),
      openCursor: (q?: unknown) => cursorOf(st.keyPath, q, false),
      openKeyCursor: (q?: unknown) => cursorOf(st.keyPath, q, true)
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

function idbReq<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error("IndexedDB request failed"));
  });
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

function walkCursor(
  source: IDBObjectStore | IDBIndex,
  query: IDBValidKey | IDBKeyRange | null | undefined,
  onEntry: (cursor: IDBCursorWithValue) => boolean | void
): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    const req = query === undefined ? source.openCursor() : source.openCursor(query);
    req.onsuccess = () => {
      const cursor = req.result;
      if (!cursor) { resolve(); return; }
      if (onEntry(cursor) === false) { resolve(); return; }
      cursor.continue();
    };
    req.onerror = () => reject(req.error ?? new Error("IndexedDB cursor failed"));
  });
}

function walkKeyCursor(
  source: IDBObjectStore | IDBIndex,
  query: IDBValidKey | IDBKeyRange | null | undefined,
  onKey: (primaryKey: IDBValidKey) => boolean | void
): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    const req =
      typeof source.openKeyCursor === "function"
        ? query === undefined ? source.openKeyCursor() : source.openKeyCursor(query)
        : query === undefined ? source.openCursor() : source.openCursor(query);
    req.onsuccess = () => {
      const cursor = req.result;
      if (!cursor) { resolve(); return; }
      if (onKey(cursor.primaryKey) === false) { resolve(); return; }
      cursor.continue();
    };
    req.onerror = () => reject(req.error ?? new Error("IndexedDB key cursor failed"));
  });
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
  [SUBTITLE_TRACKS_IDB_STORE, "trackId", [[SUBTITLE_TRACKS_INDEX_PAGE_ID, "pageId"]]],
  [AI_ARTIFACTS_IDB_STORE, "key", [[AI_ARTIFACTS_INDEX_FAMILY_BVID, ["family", "bvid"]], [AI_ARTIFACTS_INDEX_BVID, "bvid"], [AI_ARTIFACTS_INDEX_LAST_USED, "lastUsedAt"]]],
  [CHAT_IMAGES_IDB_STORE, "id", [[CHAT_IMAGES_INDEX_CONVERSATION_ID, "conversationId"], [CHAT_IMAGES_INDEX_BVID, "bvid"]]],
  [CONVERSATION_META_IDB_STORE, "id", [[CONVERSATION_META_INDEX_UPDATED_AT, "updatedAt"], [CONVERSATION_META_INDEX_CONTEXT_KEY, "contextKey"]]],
  [CONVERSATION_MESSAGES_IDB_STORE, "id", []],
  [NOTE_HIGHLIGHTS_IDB_STORE, "videoKey", [[NOTE_HIGHLIGHTS_INDEX_UPDATED_AT, "updatedAt"]]],
  [STORE_META_IDB_STORE, "key", []]
];

function migrateToV4OnUpgrade(db: IDBDatabase, tx: IDBTransaction, oldVersion: number): void {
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

  const aiStore = requireStore(AI_ARTIFACTS_IDB_STORE);
  if (aiStore.indexNames.contains(LEGACY_AI_ARTIFACTS_INDEX_FAMILY_LAST_USED) && typeof aiStore.deleteIndex === "function") {
    aiStore.deleteIndex(LEGACY_AI_ARTIFACTS_INDEX_FAMILY_LAST_USED);
  }
  const chatImgStore = requireStore(CHAT_IMAGES_IDB_STORE);
  if (chatImgStore.indexNames.contains(LEGACY_CHAT_IMAGES_INDEX_LAST_USED) && typeof chatImgStore.deleteIndex === "function") {
    chatImgStore.deleteIndex(LEGACY_CHAT_IMAGES_INDEX_LAST_USED);
  }

  const metaStore = requireStore(STORE_META_IDB_STORE);
  const nowTs = Date.now();
  if (oldVersion === 0) {
    metaStore.put(createEmptyLedger(nowTs));
    return;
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
    const convMetaStore = requireStore(CONVERSATION_META_IDB_STORE);
    const convMsgStore = requireStore(CONVERSATION_MESSAGES_IDB_STORE);
    const convReq = tx.objectStore(LEGACY_CONVERSATIONS_IDB_STORE).openCursor();
    convReq.onsuccess = () => {
      const cursor = convReq.result;
      if (!cursor) { db.deleteObjectStore(LEGACY_CONVERSATIONS_IDB_STORE); return; }
      const split = splitConversationRecord(cursor.value);
      if (split) {
        convMetaStore.put(split.meta);
        convMsgStore.put(split.body);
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
  const idbFactory = resolveIdbFactory(options);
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
    if (dbPromise) return dbPromise;
    dbPromise = new Promise<IDBDatabase>((resolve, reject) => {
      const req = idbFactory.open(dbName, SUBTITLE_IDB_VERSION);
      req.onupgradeneeded = (ev) => {
        const oldVersion = Number(ev?.oldVersion) || 0;
        const upgradeTx = req.transaction;
        if (oldVersion < SUBTITLE_IDB_VERSION && upgradeTx) {
          migrateToV4OnUpgrade(req.result, upgradeTx, oldVersion);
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
    const result = await run(tx);
    await idbTxDone(tx);
    return result;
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

  async function deletePageTracksInTx(tracksStore: IDBObjectStore, pageId: string): Promise<void> {
    const keys: IDBValidKey[] = [];
    await walkKeyCursor(tracksStore.index(SUBTITLE_TRACKS_INDEX_PAGE_ID), pageId, (pk) => { keys.push(pk); });
    for (const pk of keys) tracksStore.delete(pk);
  }

  async function readLedgerInTx(metaStore: IDBObjectStore, ts: number): Promise<VideoCacheLedgerRecord> {
    return normalizeLedger(await idbReq(metaStore.get(VIDEO_CACHE_LEDGER_META_KEY)), ts);
  }

  type AttachmentDelta = [number, number, number, number];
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
    return buildChatAttachmentsLedger(d[0], d[1], d[2], d[3], ts);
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
          ledger.imageBytes + d[0],
          ledger.textBytes + d[1],
          ledger.imageCount + d[2],
          ledger.textCount + d[3],
          ts
        )
      );
    }
  };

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

  async function deleteChatImagesForConvIdsInTx(
    imgStore: IDBObjectStore,
    convIds: readonly string[],
    metaStore?: IDBObjectStore,
    ts?: number
  ): Promise<string[]> {
    const removed = new Set<string>();
    const idx = imgStore.index(CHAT_IMAGES_INDEX_CONVERSATION_ID);
    for (const convId of convIds) {
      await walkKeyCursor(idx, convId, (pk) => { removed.add(String(pk)); });
    }
    const list = Array.from(removed);
    if (list.length === 0) return list;
    const nowTs = ts ?? now();
    const d: AttachmentDelta = [0, 0, 0, 0];
    const ledger = metaStore ? await readChatAttachmentsLedgerInTx(metaStore, imgStore, nowTs) : null;
    if (metaStore) {
      for (const id of list) {
        const existing = normalizeStoredChatImage(await idbReq(imgStore.get(id)));
        if (existing) addDelta(d, existing, -1);
      }
    }
    for (const id of list) imgStore.delete(id);
    if (metaStore && ledger) commitAttachmentDelta(metaStore, ledger, d, nowTs);
    return list;
  }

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
      [SUBTITLE_IDB_STORE, SUBTITLE_TRACKS_IDB_STORE, AI_ARTIFACTS_IDB_STORE, STORE_META_IDB_STORE],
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
    ) => Extract<SubtitleTrackRow, { tier: T }> | null
  ): Promise<SubtitleStoreWriteResult> {
    return enqueue(async () => {
      const pageId = buildSubtitlePageId(ctx.bvid, ctx.cid);
      if (!pageId) return { ok: false, evictedIds: [], error: new Error("Invalid bvid or cid for subtitle store write") };
      try {
        if (writeInterceptor) await writeInterceptor({ ...ctx, pageId });
        const ts = now();
        const trackId = buildSubtitleTrackId(pageId, tier, trackKey);
        const mutation = await withTx(
          [SUBTITLE_IDB_STORE, SUBTITLE_TRACKS_IDB_STORE, STORE_META_IDB_STORE],
          "readwrite",
          async (tx) => {
            const pagesStore = tx.objectStore(SUBTITLE_IDB_STORE);
            const tracksStore = tx.objectStore(SUBTITLE_TRACKS_IDB_STORE);
            const metaStore = tx.objectStore(STORE_META_IDB_STORE);
            const [rawHeader, rawTrack, prevLedger] = await Promise.all([
              idbReq(pagesStore.get(pageId)),
              idbReq(tracksStore.get(trackId)),
              readLedgerInTx(metaStore, ts)
            ]);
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

            nextTrack.estimatedBytes = estimateRecordBytes(nextTrack);
            header.trackIndex[trackId] = nextTrack.estimatedBytes;
            header.updatedAt = ts;
            header.lastUsed = ts;
            header.estimatedBytes = estimatePageHeaderBytes(header);
            if (header.estimatedBytes > currentMaxBytes) {
              throw new Error(`Subtitle page ${pageId} (${header.estimatedBytes} B) exceeds maxBytes (${currentMaxBytes} B)`);
            }
            const nextLedger = applyLedgerDelta(
              prevLedger,
              { subtitleBytes: header.estimatedBytes - prevPageBytes, pageCount: existed ? 0 : 1 },
              ts
            );
            tracksStore.put(nextTrack);
            pagesStore.put(header);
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
        return withTx([SUBTITLE_IDB_STORE, SUBTITLE_TRACKS_IDB_STORE], "readonly", async (tx) => {
          const header = normalizePageHeader(await idbReq(tx.objectStore(SUBTITLE_IDB_STORE).get(pageId)));
          if (!header) return null;
          const tracks = await collectCursor(
            tx.objectStore(SUBTITLE_TRACKS_IDB_STORE).index(SUBTITLE_TRACKS_INDEX_PAGE_ID),
            pageId,
            (v) => (isSubtitleTrackRow(v) ? v : null)
          );
          return assemblePageRecord(header, tracks);
        });
      }),

    listPageRecords: () =>
      enqueue(() =>
        withTx([SUBTITLE_IDB_STORE, SUBTITLE_TRACKS_IDB_STORE], "readonly", async (tx) => {
          const headers = await collectCursor(tx.objectStore(SUBTITLE_IDB_STORE), undefined, normalizePageHeader);
          const idx = tx.objectStore(SUBTITLE_TRACKS_IDB_STORE).index(SUBTITLE_TRACKS_INDEX_PAGE_ID);
          const pages: SubtitlePageRecord[] = [];
          for (const h of headers) {
            const tracks = await collectCursor(idx, h.id, (v) => (isSubtitleTrackRow(v) ? v : null));
            pages.push(assemblePageRecord(h, tracks));
          }
          return pages;
        })
      ),

    getRawTrack: (bvid, cid, trackKey, site) =>
      enqueue(async () => {
        const resolved = resolveVideoStorageIdentity(bvid, cid, site);
        const pageId = buildSubtitlePageId(resolved.bvid, resolved.cid);
        const key = String(trackKey || "").trim();
        if (!pageId || !key) return null;
        const row = await withTx(SUBTITLE_TRACKS_IDB_STORE, "readonly", (tx) =>
          idbReq(tx.objectStore(SUBTITLE_TRACKS_IDB_STORE).get(buildSubtitleTrackId(pageId, "raw", key)))
        );
        const items = isSubtitleTrackRowOfTier(row, "raw") ? row.data.items : undefined;
        if (!Array.isArray(items) || items.length === 0) return null;
        await touchPageLastUsed(pageId);
        return items.map((item) => ({ ...item }));
      }),

    async putRawTrack({ videoRef, bvid, cid, site, trackKey, lang, kind, items }) {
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
        })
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
          } else {
            const entries = await withTx(SUBTITLE_TRACKS_IDB_STORE, "readonly", (tx) =>
              collectCursor(tx.objectStore(SUBTITLE_TRACKS_IDB_STORE).index(SUBTITLE_TRACKS_INDEX_PAGE_ID), pageId, (v) =>
                isSubtitleTrackRowOfTier(v, "translated") ? v.data : null
              )
            );
            const hasExplicit = entries.some(
              (e) => e.sourceTrackKey === cleanSource && e.targetLang === cleanLang && e.translationSig !== "legacy"
            );
            if (!hasExplicit) {
              const legacyKey = buildTranslatedTrackMapKey(cleanSource, cleanLang, "legacy");
              hit = entries.find((e) => e.key === legacyKey);
            }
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

    clearTranslatedTracksForPage: ({ bvid, cid, sourceTrackKey, site }) =>
      enqueue(async () => {
        const resolved = resolveVideoStorageIdentity(bvid, cid, site);
        const pageId = buildSubtitlePageId(resolved.bvid, resolved.cid);
        if (!pageId) return [];
        return deleteTracksForPage(
          pageId,
          (row) => row.tier === "translated" && (!sourceTrackKey || row.data.sourceTrackKey === sourceTrackKey)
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
          if (writeInterceptor) {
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

    clearVideo: (bvid, cid, site) =>
      enqueue(async () => {
        const hasCid = cid !== undefined && cid !== null && String(cid).trim() !== "";
        const resolved = resolveVideoStorageIdentity(bvid, hasCid ? cid : "", site);
        if (!resolved.bvid) return { removedPageIds: [], removedArtifactKeys: [] };
        const cleanBvid = resolved.bvid;
        const cleanCid = hasCid ? resolved.cid : "";
        const ts = now();
        return withTx(
          [SUBTITLE_IDB_STORE, SUBTITLE_TRACKS_IDB_STORE, AI_ARTIFACTS_IDB_STORE, STORE_META_IDB_STORE],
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
          if (writeInterceptor) {
            await writeInterceptor({ op: "put-chat-image", pageId: "", bvid: rec.bvid, cid: "", trackKey: rec.id, key: rec.id, conversationId: rec.conversationId });
          }
          await withTx([CHAT_IMAGES_IDB_STORE, STORE_META_IDB_STORE], "readwrite", async (tx) => {
            const store = tx.objectStore(CHAT_IMAGES_IDB_STORE);
            const metaStore = tx.objectStore(STORE_META_IDB_STORE);
            const ledger = await readChatAttachmentsLedgerInTx(metaStore, store, ts);
            const existing = normalizeStoredChatImage(await idbReq(store.get(rec.id)));
            const d: AttachmentDelta = [0, 0, 0, 0];
            if (existing) addDelta(d, existing, -1);
            const nextRec: StoredChatImageRecord = { ...rec, createdAt: posTs(input?.createdAt, posTs(existing?.createdAt, ts)) };
            addDelta(d, nextRec, 1);
            store.put(nextRec);
            commitAttachmentDelta(metaStore, ledger, d, ts);
          });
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
          await withTx([CHAT_IMAGES_IDB_STORE, STORE_META_IDB_STORE], "readwrite", async (tx) => {
            const s = tx.objectStore(CHAT_IMAGES_IDB_STORE);
            const metaStore = tx.objectStore(STORE_META_IDB_STORE);
            const ledger = await readChatAttachmentsLedgerInTx(metaStore, s, ts);
            const d: AttachmentDelta = [0, 0, 0, 0];
            for (const id of uniqueIds) {
              const existing = normalizeStoredChatImage(await idbReq(s.get(id)));
              if (existing) addDelta(d, existing, -1);
              s.delete(id);
            }
            commitAttachmentDelta(metaStore, ledger, d, ts);
          });
        }
        return uniqueIds;
      }),

    deleteChatImagesByConversationIds: (conversationIds) =>
      enqueue(async () => {
        const uniqueConvIds = cleanIdList(conversationIds);
        if (uniqueConvIds.length === 0) return [];
        const ts = now();
        return withTx([CHAT_IMAGES_IDB_STORE, STORE_META_IDB_STORE], "readwrite", (tx) =>
          deleteChatImagesForConvIdsInTx(
            tx.objectStore(CHAT_IMAGES_IDB_STORE),
            uniqueConvIds,
            tx.objectStore(STORE_META_IDB_STORE),
            ts
          )
        );
      }),

    pruneChatImages: (input) =>
      enqueue(() => {
        const validConvIds = new Set(cleanIdList(input?.validConversationIds));
        const keepIds = Array.isArray(input?.keepImageIds) ? new Set(cleanIdList(input.keepImageIds)) : null;
        const ts = now();
        return withTx([CHAT_IMAGES_IDB_STORE, STORE_META_IDB_STORE], "readwrite", async (tx) => {
          const imgStore = tx.objectStore(CHAT_IMAGES_IDB_STORE);
          const metaStore = tx.objectStore(STORE_META_IDB_STORE);
          const ledger = await readChatAttachmentsLedgerInTx(metaStore, imgStore, ts);
          const d: AttachmentDelta = [0, 0, 0, 0];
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
          commitAttachmentDelta(metaStore, ledger, d, ts);
          return removed;
        });
      }),

    clearAllChatImages: () =>
      enqueue(() => {
        const ts = now();
        return withTx([CHAT_IMAGES_IDB_STORE, STORE_META_IDB_STORE], "readwrite", async (tx) => {
          const store = tx.objectStore(CHAT_IMAGES_IDB_STORE);
          const ids: string[] = [];
          await walkKeyCursor(store, undefined, (pk) => { ids.push(String(pk)); });
          store.clear();
          tx.objectStore(STORE_META_IDB_STORE).put(buildChatAttachmentsLedger(0, 0, 0, 0, ts));
          return ids;
        });
      }),

    listChatImagesByConversationId: (conversationId) =>
      enqueue(async () => {
        const cleanConvId = String(conversationId || "").trim();
        if (!cleanConvId) return [];
        const stored = await withTx(CHAT_IMAGES_IDB_STORE, "readonly", (tx) =>
          collectCursor(tx.objectStore(CHAT_IMAGES_IDB_STORE).index(CHAT_IMAGES_INDEX_CONVERSATION_ID), cleanConvId, normalizeStoredChatImage)
        );
        return (await Promise.all(stored.map(hydrateChatImageRecord))).filter((r): r is ChatImageRecord => r !== null);
      }),

    listAllChatImages: () =>
      enqueue(async () => {
        const stored = await withTx(CHAT_IMAGES_IDB_STORE, "readonly", (tx) =>
          collectCursor(tx.objectStore(CHAT_IMAGES_IDB_STORE), undefined, normalizeStoredChatImage)
        );
        return (await Promise.all(stored.map(hydrateChatImageRecord))).filter((r): r is ChatImageRecord => r !== null);
      }),

    getChatAttachmentsUsage: () =>
      enqueue(async () => {
        const ts = now();
        const { key: _k, updatedAt: _u, ...usage } = await withTx([CHAT_IMAGES_IDB_STORE, STORE_META_IDB_STORE], "readonly", (tx) =>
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

    getConversation: (id) =>
      enqueue(async () => {
        const cleanId = String(id || "").trim();
        if (!cleanId) return null;
        return withTx([CONVERSATION_META_IDB_STORE, CONVERSATION_MESSAGES_IDB_STORE], "readonly", async (tx) => {
          const [metaRaw, bodyRaw] = await Promise.all([
            idbReq(tx.objectStore(CONVERSATION_META_IDB_STORE).get(cleanId)),
            idbReq(tx.objectStore(CONVERSATION_MESSAGES_IDB_STORE).get(cleanId))
          ]);
          const meta = normalizeConversationMetaRecord(metaRaw);
          return meta
            ? assembleConversationRecord(meta, normalizeConversationMessagesRecord(bodyRaw))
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

    listConversations: () =>
      enqueue(() =>
        withTx([CONVERSATION_META_IDB_STORE, CONVERSATION_MESSAGES_IDB_STORE], "readonly", async (tx) => {
          const metas = sortByUpdatedDesc(
            await collectCursor(tx.objectStore(CONVERSATION_META_IDB_STORE), undefined, normalizeConversationMetaRecord)
          );
          const msgStore = tx.objectStore(CONVERSATION_MESSAGES_IDB_STORE);
          const bodies = await Promise.all(metas.map((m) => idbReq(msgStore.get(m.id))));
          return metas.map((m, i) => assembleConversationRecord(m, normalizeConversationMessagesRecord(bodies[i])));
        })
      ),

    countConversations: () =>
      enqueue(() =>
        withTx(CONVERSATION_META_IDB_STORE, "readonly", async (tx) =>
          Number(await idbReq(tx.objectStore(CONVERSATION_META_IDB_STORE).count())) || 0
        )
      ),

    putConversation: (record) =>
      enqueue(async () => {
        if (!record || typeof record !== "object") return;
        const split = splitConversationRecord(record);
        if (!split) return;
        await withTx([CONVERSATION_META_IDB_STORE, CONVERSATION_MESSAGES_IDB_STORE], "readwrite", async (tx) => {
          tx.objectStore(CONVERSATION_META_IDB_STORE).put(split.meta);
          tx.objectStore(CONVERSATION_MESSAGES_IDB_STORE).put(split.body);
        });
      }),

    putConversationsMany: (records) =>
      enqueue(async () => {
        if (!Array.isArray(records) || records.length === 0) return;
        await withTx([CONVERSATION_META_IDB_STORE, CONVERSATION_MESSAGES_IDB_STORE], "readwrite", async (tx) => {
          const metaStore = tx.objectStore(CONVERSATION_META_IDB_STORE);
          const msgStore = tx.objectStore(CONVERSATION_MESSAGES_IDB_STORE);
          for (const rec of records) {
            const split = splitConversationRecord(rec);
            if (!split) continue;
            metaStore.put(split.meta);
            msgStore.put(split.body);
          }
        });
      }),

    deleteConversations: (ids) =>
      enqueue(async () => {
        const cleanIds = cleanIdList(ids);
        if (cleanIds.length === 0) return [];
        const ts = now();
        await withTx([CONVERSATION_META_IDB_STORE, CONVERSATION_MESSAGES_IDB_STORE, CHAT_IMAGES_IDB_STORE, STORE_META_IDB_STORE], "readwrite", async (tx) => {
          const metaStore = tx.objectStore(CONVERSATION_META_IDB_STORE);
          const msgStore = tx.objectStore(CONVERSATION_MESSAGES_IDB_STORE);
          for (const id of cleanIds) { metaStore.delete(id); msgStore.delete(id); }
          await deleteChatImagesForConvIdsInTx(tx.objectStore(CHAT_IMAGES_IDB_STORE), cleanIds, tx.objectStore(STORE_META_IDB_STORE), ts);
        });
        return cleanIds;
      }),

    clearAllConversations: () =>
      enqueue(() => {
        const ts = now();
        return withTx([CONVERSATION_META_IDB_STORE, CONVERSATION_MESSAGES_IDB_STORE, CHAT_IMAGES_IDB_STORE, STORE_META_IDB_STORE], "readwrite", async (tx) => {
          const metaStore = tx.objectStore(CONVERSATION_META_IDB_STORE);
          const removed: string[] = [];
          await walkKeyCursor(metaStore, undefined, (pk) => { removed.push(String(pk)); });
          metaStore.clear();
          tx.objectStore(CONVERSATION_MESSAGES_IDB_STORE).clear();
          tx.objectStore(CHAT_IMAGES_IDB_STORE).clear();
          tx.objectStore(STORE_META_IDB_STORE).put(buildChatAttachmentsLedger(0, 0, 0, 0, ts));
          return removed;
        });
      }),

    pruneConversationsToLimit: (maxCount) =>
      enqueue(() => {
        const limit = Math.floor(Number(maxCount));
        const ts = now();
        return withTx([CONVERSATION_META_IDB_STORE, CONVERSATION_MESSAGES_IDB_STORE, CHAT_IMAGES_IDB_STORE, STORE_META_IDB_STORE], "readwrite", async (tx) => {
          const metaStore = tx.objectStore(CONVERSATION_META_IDB_STORE);
          const metas = sortByUpdatedDesc(
            await collectCursor(metaStore, undefined, normalizeConversationMetaRecord)
          );
          const chatMetas = metas.filter((m) => m.kind !== LIVE_TEXT_TOOL_HISTORY_KIND);
          if (!Number.isFinite(limit) || limit <= 0 || chatMetas.length <= limit) return { removedIds: [], keptCount: metas.length };
          const removedIds = chatMetas.slice(limit).map((m) => m.id);
          const msgStore = tx.objectStore(CONVERSATION_MESSAGES_IDB_STORE);
          for (const id of removedIds) { metaStore.delete(id); msgStore.delete(id); }
          await deleteChatImagesForConvIdsInTx(tx.objectStore(CHAT_IMAGES_IDB_STORE), removedIds, tx.objectStore(STORE_META_IDB_STORE), ts);
          return { removedIds, keptCount: metas.length - removedIds.length };
        });
      }),

    upsertConversationAtomic: (input) =>
      enqueue(async () => {
        const split = splitConversationRecord(input?.conversation);
        if (!split) throw new Error("Invalid conversation record");
        const ts = now();
        const preparedImages: StoredChatImageRecord[] = [];
        for (const rawImg of Array.isArray(input?.images) ? input.images : []) {
          const resolved = resolveChatImageRecord(rawImg, split.meta.id, ts);
          if (!resolved) continue;
          const rec = resolved.record;
          if (writeInterceptor) {
            await writeInterceptor({ op: "put-chat-image", pageId: "", bvid: rec.bvid, cid: "", trackKey: rec.id, key: rec.id, conversationId: rec.conversationId });
          }
          preparedImages.push(rec);
        }

        const activeImageIds = new Set<string>();
        if (split.body.kind === "chat") {
          for (const msg of split.body.messages) {
            if (!isPlainObject(msg)) continue;
            if (Array.isArray(msg.images)) {
              for (const entry of msg.images) {
                if (isPlainObject(entry) && typeof entry.idbRef === "string" && entry.idbRef.trim()) {
                  activeImageIds.add(entry.idbRef.trim());
                }
              }
            }
            if (Array.isArray(msg.attachments)) {
              for (const entry of msg.attachments) {
                if (isPlainObject(entry) && typeof entry.idbRef === "string" && entry.idbRef.trim()) {
                  activeImageIds.add(entry.idbRef.trim());
                }
              }
            }
          }
        }

        const limit = Math.floor(Number(input?.maxCount ?? 0));
        return withTx(
          [CONVERSATION_META_IDB_STORE, CONVERSATION_MESSAGES_IDB_STORE, CHAT_IMAGES_IDB_STORE, STORE_META_IDB_STORE],
          "readwrite",
          async (tx) => {
            const metaStore = tx.objectStore(CONVERSATION_META_IDB_STORE);
            const msgStore = tx.objectStore(CONVERSATION_MESSAGES_IDB_STORE);
            const imgStore = tx.objectStore(CHAT_IMAGES_IDB_STORE);
            const storeMeta = tx.objectStore(STORE_META_IDB_STORE);

            const explicitlyClearedAnchor = input?.conversation?.summaryAnchor === null;
            if (split.body.kind === "chat" && !explicitlyClearedAnchor) {
              const prevBodyRaw: unknown = await idbReq(msgStore.get(split.meta.id));
              const prevBody = normalizeConversationMessagesRecord(prevBodyRaw);
              if (prevBody?.kind === "chat" && prevBody.summaryAnchor) {
                const covered = Number(prevBody.summaryAnchor.coveredMessageCount) || 0;
                const incomingCovered = Number(split.body.summaryAnchor?.coveredMessageCount) || 0;
                if (
                  covered > 0 &&
                  covered >= incomingCovered &&
                  split.body.messages.length >= covered &&
                  Array.isArray(prevBody.messages) &&
                  prevBody.messages.length >= covered
                ) {
                  let prefixMatches = true;
                  for (let i = 0; i < covered; i += 1) {
                    const rawA = prevBody.messages[i];
                    const rawB = split.body.messages[i];
                    const a = isPlainObject(rawA) ? rawA : null;
                    const b = isPlainObject(rawB) ? rawB : null;
                    if (
                      a?.role !== b?.role ||
                      a?.content !== b?.content ||
                      (typeof a?.id === "string" && typeof b?.id === "string" && a.id !== b.id)
                    ) {
                      prefixMatches = false;
                      break;
                    }
                  }
                  if (prefixMatches) split.body.summaryAnchor = cloneValue(prevBody.summaryAnchor);
                }
              }
            }

            let attachmentLedger: ChatAttachmentsLedgerRecord | null = null;
            const ensureAttachmentLedger = async () =>
              (attachmentLedger ??= await readChatAttachmentsLedgerInTx(storeMeta, imgStore, ts));
            const d: AttachmentDelta = [0, 0, 0, 0];

            for (const img of preparedImages) {
              await ensureAttachmentLedger();
              const existingImg = normalizeStoredChatImage(await idbReq(imgStore.get(img.id)));
              if (existingImg) addDelta(d, existingImg, -1);
              const nextRec: StoredChatImageRecord = { ...img, createdAt: posTs(existingImg?.createdAt, img.createdAt) };
              addDelta(d, nextRec, 1);
              imgStore.put(nextRec);
            }

            if (split.body.kind === "chat") {
              const staleImgIds: string[] = [];
              await walkKeyCursor(imgStore.index(CHAT_IMAGES_INDEX_CONVERSATION_ID), split.meta.id, (pk) => {
                const key = String(pk);
                if (!activeImageIds.has(key)) staleImgIds.push(key);
              });
              if (staleImgIds.length > 0) {
                await ensureAttachmentLedger();
                for (const imgId of staleImgIds) {
                  const existingImg = normalizeStoredChatImage(await idbReq(imgStore.get(imgId)));
                  if (existingImg) addDelta(d, existingImg, -1);
                  imgStore.delete(imgId);
                }
              }
            }

            if (attachmentLedger) commitAttachmentDelta(storeMeta, attachmentLedger, d, ts);

            await Promise.all([
              idbReq(metaStore.put(split.meta)),
              idbReq(msgStore.put(split.body))
            ]);

            let prunedIds: string[] = [];
            if (split.meta.kind !== LIVE_TEXT_TOOL_HISTORY_KIND && Number.isFinite(limit) && limit > 0) {
              const metas = sortByUpdatedDesc(
                await collectCursor(metaStore, undefined, normalizeConversationMetaRecord)
              );
              const chatMetas = metas.filter((m) => m.kind !== LIVE_TEXT_TOOL_HISTORY_KIND);
              if (chatMetas.length > limit) {
                prunedIds = chatMetas.slice(limit).map((m) => m.id);
                for (const id of prunedIds) {
                  metaStore.delete(id);
                  msgStore.delete(id);
                }
                await deleteChatImagesForConvIdsInTx(imgStore, prunedIds, storeMeta, ts);
              }
            }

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
          metaStore.put(split.meta);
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
        return withTx(CONVERSATION_MESSAGES_IDB_STORE, "readwrite", async (tx) => {
          const msgStore = tx.objectStore(CONVERSATION_MESSAGES_IDB_STORE);
          const rawBody: unknown = await idbReq(msgStore.get(cleanId));
          const bodyRaw = normalizeConversationMessagesRecord(rawBody);
          if (!bodyRaw || bodyRaw.kind !== "chat" || !Array.isArray(bodyRaw.messages)) {
            return { updated: false };
          }
          const prevAnchor =
            bodyRaw.summaryAnchor && typeof bodyRaw.summaryAnchor === "object"
              ? bodyRaw.summaryAnchor
              : undefined;
          const prevCount = Number(prevAnchor?.coveredMessageCount) || 0;
          if (covered <= prevCount || bodyRaw.messages.length < covered) {
            return { updated: false, ...(prevAnchor ? { summaryAnchor: cloneValue(prevAnchor) } : {}) };
          }
          const rawNext = covered < bodyRaw.messages.length ? bodyRaw.messages[covered] : null;
          const nextAfterBoundary = isPlainObject(rawNext) ? rawNext : null;
          const rawLast = bodyRaw.messages[covered - 1];
          const lastCoveredMsg = isPlainObject(rawLast) ? rawLast : null;
          if (
            (nextAfterBoundary && nextAfterBoundary.role !== "user") ||
            !lastCoveredMsg ||
            lastCoveredMsg.role !== "assistant" ||
            (Array.isArray(lastCoveredMsg.tool_calls) && lastCoveredMsg.tool_calls.length > 0)
          ) {
            return { updated: false, ...(prevAnchor ? { summaryAnchor: cloneValue(prevAnchor) } : {}) };
          }
          if (Array.isArray(input.expectedCoveredMessageIds) && input.expectedCoveredMessageIds.length > 0) {
            if (input.expectedCoveredMessageIds.length !== covered) {
              return { updated: false, ...(prevAnchor ? { summaryAnchor: cloneValue(prevAnchor) } : {}) };
            }
            for (let i = 0; i < covered; i += 1) {
              const msg = bodyRaw.messages[i];
              const actualId = isPlainObject(msg) && typeof msg.id === "string" ? msg.id : "";
              if (actualId !== input.expectedCoveredMessageIds[i]) {
                return { updated: false, ...(prevAnchor ? { summaryAnchor: cloneValue(prevAnchor) } : {}) };
              }
            }
          }
          if (typeof input.expectedBoundaryContent === "string") {
            const boundary = bodyRaw.messages[covered - 1];
            const boundaryContent = isPlainObject(boundary) ? boundary.content : undefined;
            if (String(boundaryContent ?? "") !== input.expectedBoundaryContent) {
              return { updated: false, ...(prevAnchor ? { summaryAnchor: cloneValue(prevAnchor) } : {}) };
            }
          }
          const patched = cloneValue(nextAnchor);
          bodyRaw.summaryAnchor = patched;
          msgStore.put(bodyRaw);
          return { updated: true, summaryAnchor: cloneValue(patched) };
        });
      }),

    deleteConversationAtomic: (ids) =>
      enqueue(async () => {
        const cleanIds = cleanIdList(ids);
        if (cleanIds.length === 0) return { removedIds: [], removedImageIds: [] };
        const ts = now();
        return withTx(
          [CONVERSATION_META_IDB_STORE, CONVERSATION_MESSAGES_IDB_STORE, CHAT_IMAGES_IDB_STORE, STORE_META_IDB_STORE],
          "readwrite",
          async (tx) => {
            const metaStore = tx.objectStore(CONVERSATION_META_IDB_STORE);
            const msgStore = tx.objectStore(CONVERSATION_MESSAGES_IDB_STORE);
            for (const id of cleanIds) {
              metaStore.delete(id);
              msgStore.delete(id);
            }
            const removedImageIds = await deleteChatImagesForConvIdsInTx(
              tx.objectStore(CHAT_IMAGES_IDB_STORE),
              cleanIds,
              tx.objectStore(STORE_META_IDB_STORE),
              ts
            );
            return { removedIds: cleanIds, removedImageIds };
          }
        );
      }),

    clearConversationsAtomic: () =>
      enqueue(() => {
        const ts = now();
        return withTx(
          [CONVERSATION_META_IDB_STORE, CONVERSATION_MESSAGES_IDB_STORE, CHAT_IMAGES_IDB_STORE, STORE_META_IDB_STORE],
          "readwrite",
          async (tx) => {
            const metaStore = tx.objectStore(CONVERSATION_META_IDB_STORE);
            const imgStore = tx.objectStore(CHAT_IMAGES_IDB_STORE);
            const removedIds: string[] = [];
            const removedImageIds: string[] = [];
            await walkKeyCursor(metaStore, undefined, (pk) => { removedIds.push(String(pk)); });
            await walkKeyCursor(imgStore, undefined, (pk) => { removedImageIds.push(String(pk)); });
            metaStore.clear();
            tx.objectStore(CONVERSATION_MESSAGES_IDB_STORE).clear();
            imgStore.clear();
            tx.objectStore(STORE_META_IDB_STORE).put(buildChatAttachmentsLedger(0, 0, 0, 0, ts));
            return { removedIds, removedImageIds };
          }
        );
      }),

    migrateLegacyConversationsAtomic: (input) =>
      enqueue(async () => {
        const ts = now();
        const records = Array.isArray(input?.conversations) ? input.conversations : [];
        const preparedImages: StoredChatImageRecord[] = [];
        const failedInlineById = new Map<string, { mime: string; data: string }>();
        for (const rawImg of Array.isArray(input?.images) ? input.images : []) {
          const resolved = resolveChatImageRecord(rawImg, "", ts);
          if (!resolved) continue;
          const rec = resolved.record;
          if (writeInterceptor) {
            try {
              await writeInterceptor({ op: "put-chat-image", pageId: "", bvid: rec.bvid, cid: "", trackKey: rec.id, key: rec.id, conversationId: rec.conversationId });
            } catch {
              if (resolved.fallbackData) failedInlineById.set(rec.id, { mime: rec.mime, data: resolved.fallbackData });
              continue;
            }
          }
          preparedImages.push(rec);
        }

        return withTx(
          [CONVERSATION_META_IDB_STORE, CONVERSATION_MESSAGES_IDB_STORE, CHAT_IMAGES_IDB_STORE, STORE_META_IDB_STORE],
          "readwrite",
          async (tx) => {
            const storeMeta = tx.objectStore(STORE_META_IDB_STORE);
            const existingFlag = await idbReq(storeMeta.get(CONVERSATIONS_V1_MIGRATED_META_KEY));
            if (existingFlag) {
              return { migrated: false, importedCount: 0 };
            }
            const metaStore = tx.objectStore(CONVERSATION_META_IDB_STORE);
            const msgStore = tx.objectStore(CONVERSATION_MESSAGES_IDB_STORE);
            const imgStore = tx.objectStore(CHAT_IMAGES_IDB_STORE);
            if (preparedImages.length > 0) {
              const ledger = await readChatAttachmentsLedgerInTx(storeMeta, imgStore, ts);
              const d: AttachmentDelta = [0, 0, 0, 0];
              for (const img of preparedImages) {
                const existingImg = normalizeStoredChatImage(await idbReq(imgStore.get(img.id)));
                if (existingImg) addDelta(d, existingImg, -1);
                addDelta(d, img, 1);
                imgStore.put(img);
              }
              commitAttachmentDelta(storeMeta, ledger, d, ts);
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
                metaStore.put(split.meta);
                msgStore.put(split.body);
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
          tx.objectStore(STORE_META_IDB_STORE).put(buildChatAttachmentsLedger(0, 0, 0, 0, ts));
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

export async function readAiArtifactInBackground<T = unknown>(
  key: string,
  store: SubtitleIdbStore = defaultSubtitleIdbStore
): Promise<T | null> {
  return store.readAiArtifactPayloadRaw<T>(key);
}
