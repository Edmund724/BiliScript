import {
  ANALYSIS_SEGMENT_PREFIX,
  loadCachedOverviewAnalysis as coreLoadCachedOverviewAnalysis,
  runOverviewAnalysis as coreRunOverviewAnalysis,
  type BuildAnalysisSegmentCacheKeyInput,
  type OverviewArtifactCachePort,
  type OverviewArtifactTargetMeta,
  type RunOverviewAnalysisArgs,
  type RunOverviewAnalysisDeps
} from "@biliscript/core/ai/analysis-orchestrate";
import type { OverviewAnalysis } from "@biliscript/core/ai/analysis-validate";
import {
  budgetScaleSuffix,
  segmentCacheKeyStringFields
} from "@biliscript/core/ai/segment-cache-key-fields";
import type { AiContext } from "@biliscript/core/ai/types";
import { logError } from "@biliscript/core/shared/logging";
import type { OverviewAiSections } from "@biliscript/core/shared/overview-sections";
import { buildSubtitleSourceKey } from "@biliscript/core/subtitle/source-key";
import { offscreenProviderHttp } from "../core/provider-http-offscreen.js";
import { createAiArtifactFamily } from "../subtitle/ai-artifact-cache.js";
import { chatCompletion } from "./completion.js";
import {
  buildAnalysisFinalCacheKey,
  isOverviewShape,
  loadAnalysisFinal,
  loadL1Index,
  readOverviewCacheVariant,
  saveAnalysisFinal,
  saveL1Index
} from "./l1-chapter-index.js";

export { ANALYSIS_SEGMENT_PREFIX, buildAnalysisFinalCacheKey };

export type {
  BuildAnalysisSegmentCacheKeyInput,
  OverviewArtifactCachePort,
  OverviewArtifactTargetMeta,
  RunOverviewAnalysisArgs,
  RunOverviewAnalysisDeps
};

const analysisSegmentFamily = createAiArtifactFamily<OverviewAnalysis>({
  family: ANALYSIS_SEGMENT_PREFIX,
  payloadField: "analysis",
  toSourceKey: buildSubtitleSourceKey,
  validate: isOverviewShape,
  logFailure: (info) => logError("[BILISCRIPT] failed to save analysis cache after eviction", info)
});

const extensionOverviewArtifactCache: OverviewArtifactCachePort = {
  loadFinal: (key) => loadAnalysisFinal(key),
  saveFinal: (key, analysis, meta) => saveAnalysisFinal(key, analysis, meta),
  loadL1: (key) => loadL1Index(key),
  saveL1: (key, record) => saveL1Index(key, record),
  loadSegment: (key) => analysisSegmentFamily.load(key),
  saveSegment: (key, value, meta) => analysisSegmentFamily.save(key, value, meta)
};

const OVERVIEW_DEEP_CACHE_SUFFIX = "_deep";

function createOverviewCachePort(
  deep: boolean,
  base: OverviewArtifactCachePort
): OverviewArtifactCachePort {
  if (!deep) return base;
  return {
    loadFinal: (key) => base.loadFinal(`${key}${OVERVIEW_DEEP_CACHE_SUFFIX}`),
    saveFinal: (key, analysis, meta) =>
      base.saveFinal(`${key}${OVERVIEW_DEEP_CACHE_SUFFIX}`, analysis, meta),
    loadL1: (key) => base.loadL1(key),
    saveL1: (key, record) => base.saveL1(key, record),
    loadSegment: (key) => base.loadSegment(`${key}${OVERVIEW_DEEP_CACHE_SUFFIX}`),
    saveSegment: (key, value, meta) =>
      base.saveSegment(`${key}${OVERVIEW_DEEP_CACHE_SUFFIX}`, value, meta)
  };
}

export function buildAnalysisSegmentCacheKey(
  input: BuildAnalysisSegmentCacheKeyInput
): string {
  const { context, segmentIndex, signature, budgetScale = 1 } = input;
  return analysisSegmentFamily.key(
    { ...segmentCacheKeyStringFields(context), site: context?.site },
    `${segmentIndex}${budgetScaleSuffix(budgetScale)}_${String(signature ?? "")}`
  );
}

export type ExtensionRunOverviewAnalysisArgs = RunOverviewAnalysisArgs & { deep?: boolean };

export function loadCachedOverviewAnalysis(
  context: AiContext,
  rawSections?: Partial<OverviewAiSections>,
  deps?: { cache?: OverviewArtifactCachePort }
): Promise<OverviewAnalysis | null> {
  const baseCache = deps?.cache ?? extensionOverviewArtifactCache;
  const cache: OverviewArtifactCachePort = {
    ...baseCache,
    loadFinal: async (key) => {
      const variant = await readOverviewCacheVariant(key);
      return baseCache.loadFinal(
        variant === "deep" ? `${key}${OVERVIEW_DEEP_CACHE_SUFFIX}` : key
      );
    }
  };
  return coreLoadCachedOverviewAnalysis(context, rawSections, { cache });
}

export function runOverviewAnalysis(
  args: ExtensionRunOverviewAnalysisArgs,
  deps?: RunOverviewAnalysisDeps
): Promise<OverviewAnalysis> {
  const { deep = false, ...coreArgs } = args;
  const baseCache = deps?.cache ?? extensionOverviewArtifactCache;
  return coreRunOverviewAnalysis(coreArgs, {
    ...deps,
    chatCompletion: deps?.chatCompletion ?? chatCompletion,
    http: deps?.http ?? offscreenProviderHttp,
    cache: createOverviewCachePort(deep, baseCache)
  });
}
