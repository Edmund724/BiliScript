import { ANALYSIS_SEGMENT_PREFIX, type OverviewArtifactCachePort } from "@biliscript/core/ai/analysis-orchestrate";
import {
  ANALYSIS_FINAL_PREFIX,
  isOverviewShape,
  L1_INDEX_CACHE_PREFIX,
  parseL1VideoIndexCacheRecord
} from "@biliscript/core/ai/l1-chapter-index";
import { artifacts } from "./storage";
import { overviewCommunityCacheSuffix, type OverviewGenerationConfig } from "@biliscript/core/shared/overview-sections";

export function createAiCache(
  clipKey: string,
  config: OverviewGenerationConfig,
  variantSuffix = ""
): OverviewArtifactCachePort {
  const suffix = overviewCommunityCacheSuffix(config) + variantSuffix;
  const final = artifacts(ANALYSIS_FINAL_PREFIX, clipKey);
  const segment = artifacts(ANALYSIS_SEGMENT_PREFIX, clipKey);
  const index = artifacts(L1_INDEX_CACHE_PREFIX, clipKey);
  async function loadAnalysis(cache: typeof final, key: string) {
    const value = await cache.load(key + suffix);
    return isOverviewShape(value) ? value : null;
  }
  return {
    loadFinal: key => loadAnalysis(final, key),
    loadSegment: key => loadAnalysis(segment, key),
    saveFinal: (key, value) => final.save(key + suffix, value),
    saveSegment: (key, value) => segment.save(key + suffix, value),
    loadL1: async key => parseL1VideoIndexCacheRecord(await index.load(key)),
    saveL1: index.save
  };
}
