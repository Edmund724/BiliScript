import { readAsrSpacing, readSpeechReview, type DanmakuDigest, type SubtitleBodyItem, type SubtitleWord } from "@biliscript/core/shared/video-dto";
import type { SubtitleTrackKind } from "@biliscript/core/subtitle/track-selection-core";
import { DANMAKU_DIGEST_CACHE_PREFIX } from "@biliscript/core/shared/danmaku-digest";
import type { ChatToolCall, ConversationSummaryAnchor, ThinkingBlock } from "@biliscript/core/ai/types";

export type { ConversationSummaryAnchor };
import { base64ToBytes, bytesToBase64 } from "@biliscript/core/shared/bytes";
import {
  isTrackKey,
  isVideoKey,
  type ConversationId,
  type TrackKey,
  type VideoKey
} from "@biliscript/core/shared/brand";
import type { LiveTextToolRecord, SettledLiveTextToolRecord } from "../live/live-text-tool-records.js";
import type { GeneralIndexChange, GeneralMessageQuery } from "@biliscript/core/ai/general-history-port";
import type { GeneralPageAnchor, GeneralSegmentBoundary, SummaryReplacementCandidate } from "@biliscript/core/ai/conversation-types";
import type { QuizProgressStore } from "@biliscript/core/ai/quiz-progress";
import {
  normalizeSiteId,
  resolveVideoStorageKey,
  type SiteId,
  type VideoStorageKey
} from "@biliscript/reader/shared/site";
import {
  fromLegacyVideoStoragePair,
  isVideoRef,
  toVideoStorageIdentity,
  toVideoStorageKey,
  type VideoRef
} from "@biliscript/core/shared/video-ref";
import type { PersistedTextAttachmentEntry } from "@biliscript/core/shared/text-attachments";

export const SUBTITLE_IDB_NAME = "biliscript-subtitle-store";
export const SUBTITLE_IDB_VERSION = 10;

export const SUBTITLE_IDB_STORE = "subtitle_pages";
export const SUBTITLE_IDB_LAST_USED_INDEX = "by_lastUsed";
export const SUBTITLE_IDB_BVID_INDEX = "by_bvid";

export const USER_SUBTITLE_PAGES_IDB_STORE = "user_subtitle_pages";
export const USER_SUBTITLE_TRACKS_IDB_STORE = "user_subtitle_tracks";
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
export const GENERAL_MESSAGES_IDB_STORE = "general_messages";
export const GENERAL_SEGMENTS_IDB_STORE = "general_segments";
export const GENERAL_REF_COUNTS_IDB_STORE = "general_ref_counts";
export const GENERAL_PENDING_IDB_STORE = "general_pending";
export const GENERAL_SCOPE_INDEX = "by_scope";
export const GENERAL_SEQUENCE_INDEX = "by_seq";
export const GENERAL_SEGMENT_INDEX = "by_segment";
export const GENERAL_SEGMENT_ANCHORS_IDB_STORE = "general_segment_anchors";
export const GENERAL_SEARCH_INDEX_IDB_STORE = "general_search_index";
export const QUIZ_PROGRESS_IDB_STORE = "quiz_progress";

export const NOTE_HIGHLIGHTS_IDB_STORE = "note_highlights";
export const NOTE_HIGHLIGHTS_INDEX_UPDATED_AT = "by_updatedAt";

export const VIDEO_NOTE_DRAFT_SUFFIX = "note_draft_v1";
export const NOTE_DRAFTS_IDB_STORE = "note_drafts";
export const NOTE_DRAFTS_INDEX_UPDATED_AT = "by_updatedAt";
export const NOTE_DRAFTS_INDEX_BVID = "by_bvid";

export const STORE_META_IDB_STORE = "store_meta";
export const VIDEO_CACHE_LEDGER_META_KEY = "video_cache_ledger";
export const CHAT_ATTACHMENTS_LEDGER_META_KEY = "chat_attachments_ledger";
export const LEGACY_LOCAL_MIGRATION_DONE_META_KEY = "biliscript_idb_v2_migration_done";
export const CONVERSATIONS_V1_MIGRATED_META_KEY = "conversations_v1_migrated";

export const DEFAULT_SUBTITLE_CACHE_MAX_ENTRIES = 100;
export const DEFAULT_SUBTITLE_CACHE_MAX_BYTES = 150 * 1024 * 1024;

export const AI_ARTIFACT_FAMILIES = [
  "biliscript_lvs_l1_index_",
  "biliscript_lvs_analysis_final_",
  "biliscript_lvs_analysis_",
  "biliscript_lvs_summary_",
  DANMAKU_DIGEST_CACHE_PREFIX
] as const;

export type AiArtifactFamily = (typeof AI_ARTIFACT_FAMILIES)[number];

export const AI_ARTIFACT_FAMILY_KEEP_VIDEOS: Record<AiArtifactFamily, number> = {
  biliscript_lvs_l1_index_: 100,
  biliscript_lvs_analysis_final_: 100,
  biliscript_lvs_analysis_: 20,
  biliscript_lvs_summary_: 20,
  [DANMAKU_DIGEST_CACHE_PREFIX]: 100
};

const AI_ARTIFACT_FAMILIES_BY_LENGTH: readonly AiArtifactFamily[] = [
  "biliscript_lvs_analysis_final_",
  DANMAKU_DIGEST_CACHE_PREFIX,
  "biliscript_lvs_l1_index_",
  "biliscript_lvs_analysis_",
  "biliscript_lvs_summary_"
];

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

export type SubtitleTrackStorageKind = SubtitleTrackKind;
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
  preferredTrackId?: string;
  title?: string;
  coverUrl?: string;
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
  preferredTrackId?: string;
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
  edited?: boolean;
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

export interface UpdatePageMetaInput {
  videoRef?: VideoRef;
  bvid: string;
  cid: string;
  site?: SiteId;
  title?: string;
  coverUrl?: string;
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

export interface ConversationSearchHit {
  id: ConversationId;
  excerpt: string;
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

export interface PersistedConversationImageEntry {
  mime: string;
  data?: string;
  idbRef?: string;
}

export interface PersistedConversationMessage {
  createdAt?: number;
  pageAnchor?: GeneralPageAnchor;
  segmentBoundary?: GeneralSegmentBoundary;
  segmentId?: string;
  id?: string;
  role: string;
  content?: string;
  contextKey?: string;
  name?: string;
  tool_call_id?: string;
  tool_calls?: ChatToolCall[];
  images?: PersistedConversationImageEntry[];
  slashSkill?: {
    id: string;
    command: string;
    name: string;
    source: "builtin" | "custom";
  };
  userInput?: string;
  quote?: {
    text: string;
    sourceRole: "assistant" | "user";
  };
  attachments?: PersistedTextAttachmentEntry[];
  thinking?: string;
  thinkingBlocks?: ThinkingBlock[];
  thoughtSignature?: string;
  stopped?: boolean;
  turnKind?: "user" | "player-ai" | "video-note";
}

export type ConversationMessagesRecord =
  | {
      id: ConversationId;
      kind: "chat";
      segmentId?: string;
      messages: PersistedConversationMessage[];
      summaryAnchor?: ConversationSummaryAnchor;
      danmakuDigest?: DanmakuDigest;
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
  danmakuDigest?: DanmakuDigest;
}

export interface PruneConversationsResult {
  removedIds: string[];
  keptCount: number;
}

export interface UpsertConversationAtomicInput {
  conversation: PersistedConversationRecord;
  replaceSummaries?: readonly SummaryReplacementCandidate[];
  images?: readonly PutChatImageInput[];
  maxCount?: number;
  appendTurn?: {
    messages: PersistedConversationMessage[];
    replaceMessageId?: string;
  };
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
  segmentId?: string;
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

export interface NoteDraftStoreRecord {
  draftKey: string;
  site: SiteId;
  bvid: string;
  cid: string;
  contextKey: string;
  markdown: string;
  updatedAt: number;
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

export interface SubtitleIdbStore extends QuizProgressStore {
  readonly viaBackground?: true;
  getPageRecord(bvid: string, cid: string, site?: SiteId): Promise<SubtitlePageRecord | null>;
  rememberTrack(bvid: string, cid: string, trackId: string): Promise<void>;
  listPageHeaders(): Promise<SubtitlePageHeaderRecord[]>;
  listPageRecords(): Promise<SubtitlePageRecord[]>;
  updatePageMeta(input: UpdatePageMetaInput): Promise<boolean>;
  getRawTrack(bvid: string, cid: string, trackKey: string, site?: SiteId): Promise<SubtitleBodyItem[] | null>;
  putRawTrack(input: PutRawTrackInput): Promise<SubtitleStoreWriteResult>;
  getSegmentedTrack(bvid: string, cid: string, trackKey: string, segmentationSig: string, site?: SiteId): Promise<SubtitleBodyItem[] | null>;
  putSegmentedTrack(input: PutSegmentedTrackInput): Promise<SubtitleStoreWriteResult>;
  getTranslatedTrack(bvid: string, cid: string, sourceTrackKey: string, targetLang: string, translationSig?: string, site?: SiteId): Promise<SubtitleBodyItem[] | null>;
  upsertTranslatedTrack(input: UpsertTranslatedTrackInput): Promise<SubtitleStoreWriteResult>;
  deleteTrackEntry(input: DeleteTrackEntryInput): Promise<boolean>;
  pruneAsrVariants(args: { bvid: string; cid: string; keepTrackKey?: string; site?: SiteId }): Promise<string[]>;
  clearTranslatedTracksForPage(args: { bvid: string; cid: string; sourceTrackKey?: string; targetLang?: string; site?: SiteId }): Promise<string[]>;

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
  getConversationBytes(): Promise<number>;
  clearVideoCache(): Promise<void>;
  getChatAttachmentsUsage(): Promise<ChatAttachmentsUsage>;

  getVideoCacheUsage(): Promise<VideoCacheUsage>;
  syncVideoCacheMaxBytes(maxBytes: number): void;
  setVideoCacheMaxBytes(maxBytes: number): Promise<VideoCacheLimitUpdateResult>;

  getGeneralSegmentAnchor(segmentId: string): Promise<ConversationSummaryAnchor | null>;
  readGeneralMessages(query: GeneralMessageQuery): Promise<GeneralIndexChange[]>;
  repairGeneralIndex(sequences: number[]): Promise<void>;
  readGeneralIndex(keys: string[]): Promise<Record<string, string>>;
  getConversation(id: string): Promise<PersistedConversationRecord | null>;
  listConversationMetas(): Promise<ConversationMetaRecord[]>;
  searchConversationMessages(ids: string[], query: string): Promise<ConversationSearchHit[]>;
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
  deleteConversationAtomic(ids: string[], segmentId?: string): Promise<DeleteConversationAtomicResult>;
  clearConversationsAtomic(): Promise<DeleteConversationAtomicResult>;
  migrateLegacyConversationsAtomic(input: MigrateLegacyConversationsInput): Promise<MigrateLegacyConversationsResult>;

  getNoteHighlights(videoKey: string): Promise<NoteHighlightBucketRecord | null>;
  putNoteHighlights(record: NoteHighlightBucketRecord): Promise<void>;
  putNoteHighlightsMany(records: readonly NoteHighlightBucketRecord[], markMetaKey?: string, markMetaValue?: unknown): Promise<void>;
  deleteNoteHighlights(videoKey: string): Promise<boolean>;
  listNoteHighlights(): Promise<NoteHighlightBucketRecord[]>;

  getNoteDraft(draftKey: string): Promise<NoteDraftStoreRecord | null>;
  putNoteDraft(record: NoteDraftStoreRecord): Promise<void>;
  deleteNoteDraft(draftKey: string): Promise<boolean>;
  listNoteDrafts(): Promise<NoteDraftStoreRecord[]>;

  getStoreMeta<T = unknown>(key: string): Promise<T | null>;
  putStoreMeta<T = unknown>(key: string, value: T): Promise<void>;
  deleteStoreMeta(key: string): Promise<void>;

  clearAll(): Promise<void>;
  setWriteInterceptorForTests(interceptor: SubtitleStoreWriteInterceptor | null): void;
}

let cachedTextEncoder: TextEncoder | null | undefined;

function getTextEncoder(): TextEncoder | null {
  if (cachedTextEncoder === undefined) {
    cachedTextEncoder = typeof TextEncoder !== "undefined" ? new TextEncoder() : null;
  }
  return cachedTextEncoder;
}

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

function trackIdPrefix(pageId: string, tier: SubtitleTrackTier): string {
  return `${pageId}::${tier}::`;
}

export function hasSubtitleTrackTier(header: SubtitlePageHeaderRecord, tier: SubtitleTrackTier): boolean {
  const prefix = trackIdPrefix(header.id, tier);
  return Object.keys(header.trackIndex).some((id) => id.startsWith(prefix));
}

export function buildSubtitleTrackId(pageId: string, tier: SubtitleTrackTier, trackKey: string): TrackKey {
  const trackId = trackIdPrefix(pageId, tier) + trackKey;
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

export function isPlainObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

export function isFiniteNumber(value: unknown): value is number {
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
    if (raw.ocrUncertain === true) item.ocrUncertain = true;
    const speechReview = readSpeechReview(raw.speechReview);
    if (speechReview) item.speechReview = speechReview;
    const asrSpacing = readAsrSpacing(raw.asrSpacing);
    if (asrSpacing) item.asrSpacing = asrSpacing;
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

export function isBlobLike(value: unknown): value is Blob {
  if (!value || typeof value !== "object") return false;
  if (typeof Blob !== "undefined" && value instanceof Blob) return true;
  const tag = Object.prototype.toString.call(value);
  return (
    (tag === "[object Blob]" || tag === "[object File]") &&
    "size" in value &&
    typeof value.size === "number"
  );
}

export function estimateJsonBytes(value: unknown): number {
  if (value instanceof ArrayBuffer) return value.byteLength;
  if (ArrayBuffer.isView(value)) return value.byteLength;
  if (isBlobLike(value)) return value.size;
  const json = JSON.stringify(value) ?? "";
  const encoder = getTextEncoder();
  return encoder ? encoder.encode(json).byteLength : json.length * 2;
}

export const estimateRecordBytes = (record: object): number => estimateJsonBytes({ ...record, estimatedBytes: 0 });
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

export function estimatePageHeaderBytes(header: SubtitlePageHeaderRecord): number {
  let trackTotal = 0;
  for (const bytes of Object.values(header.trackIndex)) trackTotal += Number(bytes) || 0;
  const { trackIndex: _idx, ...slim } = header;
  return estimateRecordBytes(slim) + trackTotal;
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
    const encoder = getTextEncoder();
    bytes = encoder ? encoder.encode(parts.data) : new Uint8Array(0);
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

export function createEmptyLedger(ts: number): VideoCacheLedgerRecord {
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

export interface SharedMemStoreState {
  keyPath: string;
  records: Map<string, Record<string, unknown>>;
  indexes: Map<string, string | string[]>;
}

export interface SharedMemDbState {
  version: number;
  stores: Map<string, SharedMemStoreState>;
}

const DEFAULT_MEMORY_BACKING_SYMBOL = Symbol.for(
  "biliscript.defaultSubtitleIdbMemoryBacking"
);

function isSharedMemoryDbMap(value: unknown): value is Map<string, SharedMemDbState> {
  return value instanceof Map;
}

export function getSharedMemoryDbs(): Map<string, SharedMemDbState> {
  const existing: unknown = Reflect.get(globalThis, DEFAULT_MEMORY_BACKING_SYMBOL);
  if (isSharedMemoryDbMap(existing)) {
    return existing;
  }
  const dbs = new Map<string, SharedMemDbState>();
  Reflect.set(globalThis, DEFAULT_MEMORY_BACKING_SYMBOL, dbs);
  return dbs;
}

export function clearSharedMemoryNoteHighlightsForTests(): void {
  const existing: unknown = Reflect.get(globalThis, DEFAULT_MEMORY_BACKING_SYMBOL);
  if (!isSharedMemoryDbMap(existing)) return;
  for (const db of existing.values()) {
    db.stores.get(NOTE_HIGHLIGHTS_IDB_STORE)?.records.clear();
    db.stores.get(STORE_META_IDB_STORE)?.records.delete("note_highlights_migrated_v1");
  }
}

export function clearSharedMemoryDbsForTests(): void {
  const existing: unknown = Reflect.get(globalThis, DEFAULT_MEMORY_BACKING_SYMBOL);
  if (!isSharedMemoryDbMap(existing)) return;
  for (const db of existing.values()) {
    for (const st of db.stores.values()) st.records.clear();
    const meta = db.stores.get(STORE_META_IDB_STORE);
    if (meta) meta.records.set(VIDEO_CACHE_LEDGER_META_KEY, { ...createEmptyLedger(Date.now()) });
  }
}

let registeredDefaultDirectSubtitleStore: SubtitleIdbStore | null = null;

export function registerDefaultDirectSubtitleStore(store: SubtitleIdbStore): void {
  registeredDefaultDirectSubtitleStore = store;
}

export function getRegisteredDefaultDirectSubtitleStore(): SubtitleIdbStore | null {
  return registeredDefaultDirectSubtitleStore;
}
