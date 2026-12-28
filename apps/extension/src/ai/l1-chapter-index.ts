import {
  ANALYSIS_FINAL_PREFIX,
  buildClipOverviewIdentity,
  buildL1VideoIndex,
  createL1IndexCacheStore as coreCreateL1IndexCacheStore,
  DEFAULT_L1_MEMORY_MAX_ENTRIES,
  DEFAULT_L1_PROMPT_MAX_CHARS,
  DEFAULT_L1_PROMPT_MAX_TOKENS,
  estimateCompactPromptTokens,
  findL1ChapterForTime,
  isL1ChapterNode,
  isL1VideoIndexCacheRecord,
  isL1VideoIndexRecordShape,
  isOverviewShape,
  L1_INDEX_CACHE_PREFIX,
  L1_INDEX_SCHEMA_VERSION,
  parseL1VideoIndexCacheRecord,
  serializeL1DirectoryPrompt,
  unwrapL1IndexEnvelope,
  type BuildL1VideoIndexInput,
  type ClipOverviewIdentity,
  type ClipOverviewIdentityInput,
  type CreateL1IndexCacheStoreOptions,
  type L1ChapterInput,
  type L1IndexCacheStore,
  type L1IndexKeyInput,
  type RawL1VideoIndexRecord,
  type SerializeL1PromptOptions
} from "@biliscript/core/ai/l1-chapter-index";
import type { OverviewAnalysis } from "@biliscript/core/ai/analysis-validate";
import type { L1VideoIndexCacheRecord } from "@biliscript/core/ai/long-video-hybrid-types";
import { segmentCacheKeyStringFields } from "@biliscript/core/ai/segment-cache-key-fields";
import { logError } from "@biliscript/core/shared/logging";
import { resolvePureVideoStorageIdentity } from "@biliscript/core/shared/overview-sections";
import { buildSubtitleSourceKey } from "@biliscript/core/subtitle/source-key";
import type { CacheSaveResult } from "../core/cache-lru.js";
import type { SiteId } from "@biliscript/reader/shared/site";
import {
  createAiArtifactFamily,
  loadAiArtifactsBatch,
  type AiArtifactTargetMeta
} from "../subtitle/ai-artifact-cache.js";
import {
  registerSubtitleStoreResetHookForTests,
  registerVideoCacheClearHook
} from "../subtitle/store-client.js";

export {
  ANALYSIS_FINAL_PREFIX,
  DEFAULT_L1_MEMORY_MAX_ENTRIES,
  DEFAULT_L1_PROMPT_MAX_CHARS,
  DEFAULT_L1_PROMPT_MAX_TOKENS,
  L1_INDEX_CACHE_PREFIX,
  L1_INDEX_SCHEMA_VERSION,
  buildClipOverviewIdentity,
  buildL1VideoIndex,
  estimateCompactPromptTokens,
  findL1ChapterForTime,
  isL1ChapterNode,
  isL1VideoIndexCacheRecord,
  isOverviewShape,
  parseL1VideoIndexCacheRecord,
  serializeL1DirectoryPrompt,
  unwrapL1IndexEnvelope
};

export type {
  BuildL1VideoIndexInput,
  ClipOverviewIdentity,
  ClipOverviewIdentityInput,
  CreateL1IndexCacheStoreOptions,
  L1ChapterInput,
  L1IndexCacheStore,
  L1IndexKeyInput,
  SerializeL1PromptOptions
};

const analysisFinalFamily = createAiArtifactFamily<OverviewAnalysis>({
  family: ANALYSIS_FINAL_PREFIX,
  payloadField: "analysis",
  toSourceKey: buildSubtitleSourceKey,
  validate: isOverviewShape,
  logFailure: (info) => logError("[BILISCRIPT] failed to save analysis cache after eviction", info)
});

const l1IndexFamily = createAiArtifactFamily<RawL1VideoIndexRecord>({
  family: L1_INDEX_CACHE_PREFIX,
  payloadField: "index",
  toSourceKey: buildSubtitleSourceKey,
  validate: isL1VideoIndexRecordShape,
  logFailure: (info) => logError("[BILISCRIPT] failed to save L1 chapter index cache after eviction", info)
});

export function buildAnalysisFinalCacheKey(
  context: Record<string, unknown> | undefined | null,
  signature: unknown
): string {
  const fields = segmentCacheKeyStringFields(context);
  return analysisFinalFamily.key(
    { ...fields, site: context?.site },
    String(signature ?? "")
  );
}

const OVERVIEW_CACHE_VARIANT_PREFIX = "biliscript_lvs_overview_variant_";
const OVERVIEW_DEEP_CACHE_SUFFIX = "_deep";

export type OverviewCacheVariant = "fast" | "deep";

function overviewVariantStorageKey(baseFinalKey: string): string {
  return `${OVERVIEW_CACHE_VARIANT_PREFIX}${baseFinalKey}`;
}

function isStorageRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

export async function readOverviewCacheVariant(baseFinalKey: string): Promise<OverviewCacheVariant> {
  if (!baseFinalKey) return "fast";
  const storage = globalThis.chrome?.storage?.local;
  if (!storage) return "fast";
  try {
    const key = overviewVariantStorageKey(baseFinalKey);
    const stored: unknown = await storage.get(key);
    return isStorageRecord(stored) && stored[key] === "deep" ? "deep" : "fast";
  } catch {
    return "fast";
  }
}

async function writeOverviewCacheVariant(
  baseFinalKey: string,
  variant: OverviewCacheVariant
): Promise<void> {
  if (!baseFinalKey) return;
  const storage = globalThis.chrome?.storage?.local;
  if (!storage) return;
  try {
    await storage.set({ [overviewVariantStorageKey(baseFinalKey)]: variant });
  } catch {
  }
}

function splitFinalKeyVariant(key: string): { baseKey: string; variant: OverviewCacheVariant } {
  return key.endsWith(OVERVIEW_DEEP_CACHE_SUFFIX)
    ? { baseKey: key.slice(0, -OVERVIEW_DEEP_CACHE_SUFFIX.length), variant: "deep" }
    : { baseKey: key, variant: "fast" };
}

export const loadAnalysisFinal = async (key: string): Promise<OverviewAnalysis | null> => {
  const analysis = await analysisFinalFamily.load(key);
  if (analysis) {
    const { baseKey, variant } = splitFinalKeyVariant(key);
    await writeOverviewCacheVariant(baseKey, variant);
  }
  return analysis;
};

export const saveAnalysisFinal = async (
  key: string,
  analysis: OverviewAnalysis,
  meta?: AiArtifactTargetMeta
): Promise<CacheSaveResult> => {
  const result = await analysisFinalFamily.save(key, analysis, meta);
  if (result.ok) {
    const { baseKey, variant } = splitFinalKeyVariant(key);
    await writeOverviewCacheVariant(baseKey, variant);
  }
  return result;
};

export function buildL1IndexCacheKey(input: L1IndexKeyInput): string {
  const resolved = resolvePureVideoStorageIdentity(input.bvid, input.cid, input.site);
  return l1IndexFamily.key(
    {
      bvid: resolved.bvid,
      cid: resolved.cid,
      site: resolved.site,
      subtitleId: input.subtitleId,
      subtitleUrl: input.subtitleUrl,
      lang: input.subtitleLang
    },
    String(input.subtitleSignature || "").trim()
  );
}

export function createL1IndexCacheStore(
  options: CreateL1IndexCacheStoreOptions = {}
): L1IndexCacheStore {
  return coreCreateL1IndexCacheStore({
    ...options,
    persistLoad:
      options.persistLoad ??
      (async (key: string) => parseL1VideoIndexCacheRecord(await l1IndexFamily.load(key))),
    persistSave:
      options.persistSave ??
      ((key: string, record: L1VideoIndexCacheRecord) =>
        l1IndexFamily.save(key, record, { bvid: record.bvid, cid: record.cid })),
    persistRemove: options.persistRemove ?? ((key: string) => l1IndexFamily.remove(key))
  });
}

const defaultL1Store = createL1IndexCacheStore();
registerVideoCacheClearHook((bvid, cid) => {
  if (bvid) defaultL1Store.clearMemoryByVideo(bvid, cid);
  else defaultL1Store.clearMemory();
});
registerSubtitleStoreResetHookForTests(() => {
  defaultL1Store.clearMemory();
});

export const loadL1Index = (key: string) => defaultL1Store.load(key);
export const saveL1Index = (key: string, record: L1VideoIndexCacheRecord) =>
  defaultL1Store.save(key, record);
export const removeL1Index = (key: string) => defaultL1Store.remove(key);
export const clearL1IndexMemoryCache = () => defaultL1Store.clearMemory();
export const clearL1IndexMemoryForVideo = (bvid: string, cid?: string, site?: SiteId) =>
  defaultL1Store.clearMemoryByVideo(bvid, cid, site);

export async function readCachedClipL1Index(
  input: ClipOverviewIdentityInput | null | undefined
): Promise<L1VideoIndexCacheRecord | null> {
  const identity = buildClipOverviewIdentity(input);
  if (!identity.hasCacheIdentity) {
    return null;
  }
  return loadL1Index(identity.l1Key);
}

export interface CachedClipOverviewArtifacts {
  analysisFinal: OverviewAnalysis | null;
  l1Index: L1VideoIndexCacheRecord | null;
}

export async function readCachedClipOverviewArtifacts(
  input: ClipOverviewIdentityInput | null | undefined
): Promise<CachedClipOverviewArtifacts> {
  const identity = buildClipOverviewIdentity(input, { summary: true, chapters: true });
  if (!identity.hasCacheIdentity) {
    return { analysisFinal: null, l1Index: null };
  }
  const baseFinalKey = identity.effectiveFinalKey;
  const variant = await readOverviewCacheVariant(baseFinalKey);
  const finalKey = variant === "deep" ? `${baseFinalKey}${OVERVIEW_DEEP_CACHE_SUFFIX}` : baseFinalKey;
  const memL1 = defaultL1Store.getMemory(identity.l1Key);
  try {
    if (memL1) {
      const analysisFinal = await loadAnalysisFinal(finalKey);
      return { analysisFinal, l1Index: memL1 };
    }
    const [rawAnalysis, rawL1] = await loadAiArtifactsBatch([
      {
        key: finalKey,
        family: ANALYSIS_FINAL_PREFIX,
        payloadField: "analysis",
        bvid: identity.bvid,
        cid: identity.cid,
        site: identity.site,
        validate: isOverviewShape
      },
      {
        key: identity.l1Key,
        family: L1_INDEX_CACHE_PREFIX,
        payloadField: "index",
        bvid: identity.bvid,
        cid: identity.cid,
        site: identity.site,
        validate: isL1VideoIndexRecordShape
      }
    ]);
    const analysisFinal = isOverviewShape(rawAnalysis) ? rawAnalysis : null;
    const l1Index = parseL1VideoIndexCacheRecord(rawL1);
    if (l1Index) {
      defaultL1Store.setMemory(identity.l1Key, l1Index);
    }
    return { analysisFinal, l1Index };
  } catch {
    return { analysisFinal: null, l1Index: memL1 };
  }
}
