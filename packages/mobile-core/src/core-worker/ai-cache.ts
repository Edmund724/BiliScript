import { ANALYSIS_SEGMENT_PREFIX, type OverviewArtifactCachePort } from "@biliscript/core/ai/analysis-orchestrate";
import {
  ANALYSIS_FINAL_PREFIX,
  isOverviewShape,
  L1_INDEX_CACHE_PREFIX,
  parseL1VideoIndexCacheRecord
} from "@biliscript/core/ai/l1-chapter-index";
import type { StoragePort } from "@biliscript/core/ports/storage";
import { overviewCommunityCacheSuffix, type OverviewGenerationConfig } from "@biliscript/core/shared/overview-sections";

export function createAiCache(
  storage: StoragePort,
  clipKey: string,
  config: OverviewGenerationConfig,
  variantSuffix = ""
): OverviewArtifactCachePort {
  const suffix = overviewCommunityCacheSuffix(config) + variantSuffix;
  async function load(key: string) {
    const value = await storage.get("cache", key);
    if (value !== undefined) await storage.touchCacheEntry(key);
    return value;
  }
  async function loadAnalysis(key: string) {
    const value = await load(key + suffix);
    return isOverviewShape(value) ? value : null;
  }
  return {
    loadFinal: loadAnalysis,
    loadSegment: loadAnalysis,
    saveFinal: (key, value) =>
      storage.writeCacheEntry(key + suffix, value, { family: ANALYSIS_FINAL_PREFIX, clipKey }),
    saveSegment: (key, value) =>
      storage.writeCacheEntry(key + suffix, value, { family: ANALYSIS_SEGMENT_PREFIX, clipKey }),
    loadL1: async key => parseL1VideoIndexCacheRecord(await load(key)),
    saveL1: (key, value) => storage.writeCacheEntry(key, value, { family: L1_INDEX_CACHE_PREFIX, clipKey })
  };
}
