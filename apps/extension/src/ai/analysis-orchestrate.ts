import {
  ANALYSIS_SEGMENT_PREFIX,
  buildAnalysisSegmentCacheKey as coreBuildAnalysisSegmentCacheKey,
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
import { providerFetchViaOffscreen } from "../core/provider-http-offscreen.js";
import { createAiArtifactFamily } from "../subtitle/ai-artifact-cache.js";
import { chatCompletion } from "./completion.js";
import {
  buildAnalysisFinalCacheKey,
  isOverviewShape,
  loadAnalysisFinal,
  loadL1Index,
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

export function buildAnalysisSegmentCacheKey(
  input: BuildAnalysisSegmentCacheKeyInput
): string {
  const { context, segmentIndex, signature, budgetScale = 1 } = input;
  return analysisSegmentFamily.key(
    { ...segmentCacheKeyStringFields(context), site: context?.site },
    `${segmentIndex}${budgetScaleSuffix(budgetScale)}_${String(signature ?? "")}`
  ) || coreBuildAnalysisSegmentCacheKey(input);
}

export function loadCachedOverviewAnalysis(
  context: AiContext,
  rawSections?: Partial<OverviewAiSections>,
  deps?: { cache?: OverviewArtifactCachePort }
): Promise<OverviewAnalysis | null> {
  return coreLoadCachedOverviewAnalysis(context, rawSections, {
    cache: deps?.cache ?? extensionOverviewArtifactCache
  });
}

export function runOverviewAnalysis(
  args: RunOverviewAnalysisArgs,
  deps?: RunOverviewAnalysisDeps
): Promise<OverviewAnalysis> {
  return coreRunOverviewAnalysis(args, {
    ...deps,
    chatCompletion: deps?.chatCompletion ?? chatCompletion,
    ...(deps?.http === undefined
      ? { fetchImpl: deps?.fetchImpl ?? providerFetchViaOffscreen }
      : {}),
    cache: deps?.cache ?? extensionOverviewArtifactCache
  });
}
