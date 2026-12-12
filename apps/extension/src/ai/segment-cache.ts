import { logError } from "@biliscript/core/shared/logging";
import { normalizeSiteId, type SiteId } from "../shared/site.js";
import { fromLegacyVideoStoragePair, toVideoStorageIdentity } from "@biliscript/core/shared/video-ref";
import { buildSubtitleSourceKey } from "@biliscript/core/subtitle/source-key";
import {
  createAiArtifactFamilyWithStore,
  type AiArtifactTargetMeta
} from "../subtitle/ai-artifact-core.js";
import { resolveDirectSubtitleStore } from "../subtitle/direct-store.js";
import { resolveVideoStorageIdentity, type SubtitleIdbStore } from "../subtitle/idb-leaf.js";
import type { EvictionFailure, EvictionResult } from "../core/cache-lru.js";
import {
  L1_INDEX_CACHE_PREFIX,
  isL1VideoIndexRecordShape,
  parseL1VideoIndexCacheRecord,
  type RawL1VideoIndexRecord
} from "./l1-index-schema.js";
import type { L1VideoIndexCacheRecord } from "@biliscript/core/ai/long-video-hybrid-types";
import {
  segmentCacheKeyFields,
  segmentCacheKeyStringFields,
  type SegmentCacheContextFields
} from "@biliscript/core/ai/segment-cache-key-fields";

const SEGMENT_SUMMARY_PREFIX = "biliscript_lvs_summary_";

function createSummaryFamily(getStore: () => SubtitleIdbStore) {
  return createAiArtifactFamilyWithStore<string>({
    family: SEGMENT_SUMMARY_PREFIX,
    payloadField: "summary",
    toSourceKey: buildSubtitleSourceKey,
    validate: (value) => typeof value === "string",
    logFailure: (info) => logError("[BILISCRIPT] failed to save segment summary cache after eviction", info),
    getStore
  });
}

function createL1IndexReaderFamily(getStore: () => SubtitleIdbStore) {
  return createAiArtifactFamilyWithStore<RawL1VideoIndexRecord>({
    family: L1_INDEX_CACHE_PREFIX,
    payloadField: "index",
    toSourceKey: buildSubtitleSourceKey,
    validate: isL1VideoIndexRecordShape,
    getStore
  });
}

interface SegmentKeyOptions {
  bvid: unknown;
  cid: unknown;
  site?: SiteId | unknown;
  subtitleId?: unknown;
  subtitleUrl?: unknown;
  lang?: unknown;
  segmentIndex: number | string | unknown;
  budgetScale?: number | string | unknown;
}

export function budgetScaleSuffix(budgetScale: unknown): string {
  const scale = Number(budgetScale);
  return Number.isFinite(scale) && scale !== 1 ? `_b${Math.round(scale * 100)}` : "";
}

export { segmentCacheKeyFields, segmentCacheKeyStringFields };

type SaveResult = EvictionResult | EvictionFailure;

function parseSummarySegmentIndex(key: string, keyPrefix: string, scaleSuffix: string): number | null {
  const tail = String(key).slice(keyPrefix.length);
  if (!tail) {
    return null;
  }
  if (!scaleSuffix) {
    if (/_b\d+$/.test(tail)) {
      return null;
    }
    const n = Number(tail);
    return Number.isFinite(n) ? n : null;
  }
  if (!tail.endsWith(scaleSuffix)) {
    return null;
  }
  const indexPart = tail.slice(0, tail.length - scaleSuffix.length);
  if (!indexPart) {
    return null;
  }
  const n = Number(indexPart);
  return Number.isFinite(n) ? n : null;
}

interface LoadStoredSegmentSummariesInput {
  bvid?: string;
  cid?: string;
  site?: SiteId | unknown;
  subtitleId?: string;
  subtitleUrl?: string;
  lang?: string;
  budgetScale?: number | string | unknown;
}

interface LoadStoredL1IndexInput {
  bvid?: string;
  cid?: string;
  site?: SiteId | unknown;
  subtitleId?: string;
  subtitleUrl?: string;
  lang?: string;
}

function resolveSegmentStorageIdentity(
  bvid: unknown,
  cid: unknown,
  site?: SiteId | unknown
): { site: SiteId; bvid: string; cid: string } | null {
  const explicitSite =
    site !== undefined && site !== null && String(site).trim() !== ""
      ? normalizeSiteId(site)
      : undefined;
  const ref = fromLegacyVideoStoragePair({
    bvid: bvid !== undefined && bvid !== null ? String(bvid) : undefined,
    cid:
      typeof cid === "string" || typeof cid === "number"
        ? cid
        : cid !== undefined && cid !== null
          ? String(cid)
          : undefined,
    ...(explicitSite !== undefined ? { site: explicitSite } : {})
  });
  if (ref) {
    switch (ref.site) {
      case "bilibili":
      case "youtube": {
        const identity = toVideoStorageIdentity(ref);
        return identity.bvid && identity.cid
          ? { site: identity.site, bvid: identity.bvid, cid: identity.cid }
          : null;
      }
      default: {
        const _exhaustive: never = ref;
        return _exhaustive;
      }
    }
  }
  const fallback = resolveVideoStorageIdentity(bvid, cid, site);
  return fallback.bvid && fallback.cid
    ? { site: fallback.site, bvid: fallback.bvid, cid: fallback.cid }
    : null;
}

export function createSegmentCacheStoreOps(getStore: () => SubtitleIdbStore) {
  const summaryFamily = createSummaryFamily(getStore);
  const l1IndexReaderFamily = createL1IndexReaderFamily(getStore);

  function getSegmentSummaryKey({
    bvid,
    cid,
    site,
    subtitleId = "",
    subtitleUrl = "",
    lang = "",
    segmentIndex,
    budgetScale = 1
  }: SegmentKeyOptions): string {
    return summaryFamily.key(
      { bvid, cid, site, subtitleId, subtitleUrl, lang },
      `${segmentIndex}${budgetScaleSuffix(budgetScale)}`
    );
  }

  function buildSegmentSummaryCacheKey(
    context: SegmentCacheContextFields | null | undefined,
    segmentIndex: number | string | unknown,
    budgetScale: number | string | unknown = 1
  ): string {
    return getSegmentSummaryKey({
      ...segmentCacheKeyStringFields(context),
      site: context?.site,
      segmentIndex,
      budgetScale
    });
  }

  async function loadSegmentSummary(key: string): Promise<string | null> {
    return summaryFamily.load(key);
  }

  async function loadSegmentSummariesByKeys(keys: string[]): Promise<(string | null)[]> {
    return summaryFamily.loadMany(keys);
  }

  async function saveSegmentSummary(
    key: string,
    summary: string,
    meta?: AiArtifactTargetMeta
  ): Promise<SaveResult> {
    return summaryFamily.save(key, summary, meta);
  }

  async function loadStoredSegmentSummaries({
    bvid,
    cid,
    site,
    subtitleId = "",
    subtitleUrl = "",
    lang = "",
    budgetScale = 1
  }: LoadStoredSegmentSummariesInput = {}): Promise<string[]> {
    try {
      const resolved = resolveSegmentStorageIdentity(bvid, cid, site);
      if (!resolved) {
        return [];
      }
      const sourceKey = buildSubtitleSourceKey(subtitleId, subtitleUrl, lang);
      const keyPrefix = `${SEGMENT_SUMMARY_PREFIX}${resolved.bvid}_${resolved.cid}_${sourceKey}_`;
      const scaleSuffix = budgetScaleSuffix(budgetScale);
      const items = await summaryFamily.loadByPrefix(resolved.bvid, keyPrefix, resolved.site);

      const entries: Array<{ index: number; summary: string }> = [];
      for (const item of items) {
        if (!item.key.startsWith(keyPrefix)) {
          continue;
        }
        const segmentIndex = parseSummarySegmentIndex(item.key, keyPrefix, scaleSuffix);
        if (segmentIndex === null) {
          continue;
        }
        if (typeof item.payload === "string" && item.payload.trim().length > 0) {
          entries.push({ index: segmentIndex, summary: item.payload });
        }
      }
      entries.sort((a, b) => a.index - b.index);
      return entries.map((entry) => entry.summary);
    } catch {
      return [];
    }
  }

  async function loadStoredL1Index({
    bvid,
    cid,
    site,
    subtitleId = "",
    subtitleUrl = "",
    lang = ""
  }: LoadStoredL1IndexInput = {}): Promise<L1VideoIndexCacheRecord | null> {
    try {
      const resolved = resolveSegmentStorageIdentity(bvid, cid, site);
      if (!resolved) {
        return null;
      }
      const sourceKey = buildSubtitleSourceKey(subtitleId, subtitleUrl, lang);
      const keyPrefix = `${L1_INDEX_CACHE_PREFIX}${resolved.bvid}_${resolved.cid}_${sourceKey}_`;
      const items = await l1IndexReaderFamily.loadByPrefix(resolved.bvid, keyPrefix, resolved.site);
      let best: L1VideoIndexCacheRecord | null = null;
      for (const item of items) {
        if (!item.key.startsWith(keyPrefix)) {
          continue;
        }
        const candidate = parseL1VideoIndexCacheRecord(item.payload);
        if (!candidate) {
          continue;
        }
        if (!best || (candidate.updatedAt || 0) >= (best.updatedAt || 0)) {
          best = candidate;
        }
      }
      return best;
    } catch {
      return null;
    }
  }

  return {
    getSegmentSummaryKey,
    buildSegmentSummaryCacheKey,
    loadSegmentSummary,
    loadSegmentSummariesByKeys,
    saveSegmentSummary,
    loadStoredSegmentSummaries,
    loadStoredL1Index
  };
}

const defaultOps = createSegmentCacheStoreOps(resolveDirectSubtitleStore);

export const getSegmentSummaryKey = defaultOps.getSegmentSummaryKey;
export const buildSegmentSummaryCacheKey = defaultOps.buildSegmentSummaryCacheKey;
export const loadSegmentSummary = defaultOps.loadSegmentSummary;
export const loadSegmentSummariesByKeys = defaultOps.loadSegmentSummariesByKeys;
export const saveSegmentSummary = defaultOps.saveSegmentSummary;
export const loadStoredSegmentSummaries = defaultOps.loadStoredSegmentSummaries;
export const loadStoredL1Index = defaultOps.loadStoredL1Index;
