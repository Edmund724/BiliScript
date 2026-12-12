import { CacheWriteError, type CacheSaveResult } from "../settings/cache-lru.js";
import type { ChapterSource } from "../shared/chapter-outline.js";
import {
  resolvePureVideoStorageIdentity,
  type OverviewAiSections
} from "../shared/overview-sections.js";
import {
  resolveOverviewClipIdentity,
  type OverviewClipIdentityInput
} from "./overview-identity.js";
import type { SiteId } from "../shared/site.js";
import { buildSubtitleSourceKey } from "../subtitle/source-key.js";
import {
  DEFAULT_L1_MEMORY_MAX_ENTRIES,
  L1_INDEX_CACHE_PREFIX,
  L1_INDEX_SCHEMA_VERSION,
  findL1ChapterForTime,
  isL1ChapterNode,
  isL1QuoteRef,
  isL1VideoIndexCacheRecord,
  isL1VideoIndexRecordShape,
  parseL1VideoIndexCacheRecord,
  unwrapL1IndexEnvelope,
  type RawL1VideoIndexRecord
} from "./l1-index-schema.js";
import {
  DEFAULT_L1_PROMPT_MAX_CHARS,
  DEFAULT_L1_PROMPT_MAX_TOKENS,
  buildL1VideoIndex,
  estimateCompactPromptTokens,
  serializeL1DirectoryPrompt,
  type BuildL1VideoIndexInput,
  type L1ChapterInput,
  type L1QuoteInput,
  type SerializeL1PromptOptions
} from "./l1-directory.js";
import {
  formatAiArtifactCacheKey,
  segmentCacheKeyStringFields
} from "./segment-cache-key-fields.js";
import type { OverviewAnalysis } from "./analysis-validate.js";
import type { L1VideoIndexCacheRecord } from "./long-video-hybrid-types.js";

export {
  DEFAULT_L1_MEMORY_MAX_ENTRIES,
  DEFAULT_L1_PROMPT_MAX_CHARS,
  DEFAULT_L1_PROMPT_MAX_TOKENS,
  L1_INDEX_CACHE_PREFIX,
  L1_INDEX_SCHEMA_VERSION,
  buildL1VideoIndex,
  estimateCompactPromptTokens,
  findL1ChapterForTime,
  isL1ChapterNode,
  isL1QuoteRef,
  isL1VideoIndexCacheRecord,
  isL1VideoIndexRecordShape,
  parseL1VideoIndexCacheRecord,
  serializeL1DirectoryPrompt,
  unwrapL1IndexEnvelope
};
export type {
  BuildL1VideoIndexInput,
  L1ChapterInput,
  L1QuoteInput,
  RawL1VideoIndexRecord,
  SerializeL1PromptOptions
};

export const ANALYSIS_FINAL_PREFIX = "biliscript_lvs_analysis_final_";

export function isOverviewShape(value: unknown): value is OverviewAnalysis {
  return Boolean(
    value &&
      typeof value === "object" &&
      Array.isArray((value as { chapters?: unknown }).chapters) &&
      Array.isArray((value as { quotes?: unknown }).quotes)
  );
}

export function buildAnalysisFinalCacheKey(
  context: Record<string, unknown> | undefined | null,
  signature: unknown
): string {
  const fields = segmentCacheKeyStringFields(context);
  const resolved = resolvePureVideoStorageIdentity(fields.bvid, fields.cid, context?.site);
  const sourceKey = buildSubtitleSourceKey(fields.subtitleId, fields.subtitleUrl, fields.lang);
  return formatAiArtifactCacheKey(
    ANALYSIS_FINAL_PREFIX,
    resolved.bvid,
    resolved.cid,
    sourceKey,
    signature ?? ""
  );
}

export interface L1IndexKeyInput {
  bvid: string;
  cid: string;
  site?: SiteId | unknown;
  subtitleId?: unknown;
  subtitleUrl?: unknown;
  subtitleLang?: unknown;
  subtitleSignature: string;
}

export function buildL1IndexCacheKey(input: L1IndexKeyInput): string {
  const resolved = resolvePureVideoStorageIdentity(input.bvid, input.cid, input.site);
  const sourceKey = buildSubtitleSourceKey(input.subtitleId, input.subtitleUrl, input.subtitleLang);
  return formatAiArtifactCacheKey(
    L1_INDEX_CACHE_PREFIX,
    resolved.bvid,
    resolved.cid,
    sourceKey,
    String(input.subtitleSignature || "").trim()
  );
}

export type ClipOverviewIdentityInput = OverviewClipIdentityInput;

export interface ClipOverviewIdentity {
  site: SiteId;
  bvid: string;
  cid: string;
  subtitleId: unknown;
  subtitleUrl: unknown;
  subtitleLang: unknown;
  body: unknown[];
  chapterSource: ChapterSource;
  signature: string;
  sectionSuffix: string;
  finalKey: string;
  effectiveFinalKey: string;
  l1Key: string;
  hasCacheIdentity: boolean;
}

export function buildClipOverviewIdentity(
  input: ClipOverviewIdentityInput | null | undefined,
  sections?: Partial<OverviewAiSections> | null
): ClipOverviewIdentity {
  const pure = resolveOverviewClipIdentity(input, sections);
  const finalKey = buildAnalysisFinalCacheKey(
    {
      bvid: pure.bvid,
      cid: pure.cid,
      site: pure.site,
      selectedSubtitleId: pure.subtitleId,
      selectedSubtitleUrl: pure.subtitleUrl,
      subtitleLang: pure.subtitleLang
    },
    pure.finalSignature
  );
  const l1Key = buildL1IndexCacheKey({
    bvid: pure.bvid,
    cid: pure.cid,
    site: pure.site,
    subtitleId: pure.subtitleId,
    subtitleUrl: pure.subtitleUrl,
    subtitleLang: pure.subtitleLang,
    subtitleSignature: pure.subtitleSignature
  });

  return {
    site: pure.site,
    bvid: pure.bvid,
    cid: pure.cid,
    subtitleId: pure.subtitleId,
    subtitleUrl: pure.subtitleUrl,
    subtitleLang: pure.subtitleLang,
    body: pure.body,
    chapterSource: pure.chapterSource,
    signature: pure.subtitleSignature,
    sectionSuffix: pure.sectionSuffix,
    finalKey,
    effectiveFinalKey: `${finalKey}${pure.sectionSuffix}`,
    l1Key,
    hasCacheIdentity: pure.hasCacheIdentity
  };
}

export interface L1IndexCacheStore {
  getMemory(key: string): L1VideoIndexCacheRecord | null;
  setMemory(key: string, record: L1VideoIndexCacheRecord): void;
  clearMemory(): void;
  clearMemoryByVideo(bvid: string, cid?: string, site?: SiteId): void;
  load(key: string): Promise<L1VideoIndexCacheRecord | null>;
  save(key: string, record: L1VideoIndexCacheRecord): Promise<CacheSaveResult>;
  remove(key: string): Promise<void>;
}

export interface CreateL1IndexCacheStoreOptions {
  maxMemoryEntries?: number;
  persistLoad?: (key: string) => Promise<L1VideoIndexCacheRecord | null>;
  persistSave?: (key: string, record: L1VideoIndexCacheRecord) => Promise<CacheSaveResult>;
  persistRemove?: (key: string) => Promise<void>;
}

export function createL1IndexCacheStore(options: CreateL1IndexCacheStoreOptions = {}): L1IndexCacheStore {
  const maxMemoryEntries = Math.max(
    1,
    Math.floor(Number(options.maxMemoryEntries ?? DEFAULT_L1_MEMORY_MAX_ENTRIES) || DEFAULT_L1_MEMORY_MAX_ENTRIES)
  );
  const persistLoad = options.persistLoad ?? (async () => null);
  const persistSave = options.persistSave ?? (async () => ({ ok: true as const }));
  const persistRemove = options.persistRemove ?? (async () => {});

  const memoryCache = new Map<string, L1VideoIndexCacheRecord>();

  function getMemory(key: string): L1VideoIndexCacheRecord | null {
    const hit = memoryCache.get(key);
    if (!hit) {
      return null;
    }
    memoryCache.delete(key);
    memoryCache.set(key, hit);
    return hit;
  }

  function setMemory(key: string, record: L1VideoIndexCacheRecord): void {
    if (!key || !isL1VideoIndexCacheRecord(record)) {
      return;
    }
    if (memoryCache.has(key)) {
      memoryCache.delete(key);
    }
    memoryCache.set(key, record);
    while (memoryCache.size > maxMemoryEntries) {
      const oldestKey = memoryCache.keys().next().value;
      if (oldestKey === undefined) {
        break;
      }
      memoryCache.delete(oldestKey);
    }
  }

  function clearMemoryByVideo(bvid: string, cid?: string, site?: SiteId): void {
    const rawBvid = String(bvid || "").trim();
    const hasCid = cid !== undefined && cid !== null && String(cid).trim() !== "";
    const resolved = resolvePureVideoStorageIdentity(rawBvid, hasCid ? cid : "", site);
    const cleanBvid = resolved.bvid;
    const cleanCid = hasCid ? resolved.cid : "";
    if (!cleanBvid) {
      return;
    }
    const keyPrefix = cleanCid
      ? `${L1_INDEX_CACHE_PREFIX}${cleanBvid}_${cleanCid}_`
      : `${L1_INDEX_CACHE_PREFIX}${cleanBvid}_`;
    for (const [key, record] of memoryCache.entries()) {
      const matchesBvid = record.bvid === cleanBvid || record.bvid === rawBvid;
      const matchesRecord = matchesBvid && (!cleanCid || record.cid === cleanCid);
      if (matchesRecord || key.startsWith(keyPrefix)) {
        memoryCache.delete(key);
      }
    }
  }

  return {
    getMemory,
    setMemory,
    clearMemory(): void {
      memoryCache.clear();
    },
    clearMemoryByVideo,
    async load(key: string): Promise<L1VideoIndexCacheRecord | null> {
      if (!key) {
        return null;
      }
      const memHit = getMemory(key);
      if (memHit) {
        return memHit;
      }
      const persisted = await persistLoad(key);
      const parsed = parseL1VideoIndexCacheRecord(persisted);
      if (parsed) {
        setMemory(key, parsed);
        return parsed;
      }
      return null;
    },
    async save(key: string, record: L1VideoIndexCacheRecord): Promise<CacheSaveResult> {
      if (!key || !isL1VideoIndexCacheRecord(record) || !record.bvid || !record.cid) {
        return {
          ok: false,
          error: new CacheWriteError("L1 索引缓存写入拒绝：缺少合法的 bvid/cid 或索引结构不合法")
        };
      }
      setMemory(key, record);
      return persistSave(key, record);
    },
    async remove(key: string): Promise<void> {
      if (!key) {
        return;
      }
      memoryCache.delete(key);
      await persistRemove(key);
    }
  };
}
