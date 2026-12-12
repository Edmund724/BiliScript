import {
  buildCompressedSummary,
  hasFinalNote,
  lastAssistantContent,
  loadSegmentSummaries as coreLoadSegmentSummaries,
  RECENT_TURNS_DEFAULT,
  resolveFollowupContext as coreResolveFollowupContext,
  SEGMENT_SUMMARIES_MAX_CHARS,
  trimRecentTurns,
  type LoadSegmentSummariesInput,
  type ResolveFollowupContextInput
} from "@biliscript/core/ai/followup-context";
import type { AiContext } from "@biliscript/core/ai/types";
import { segmentCacheProxy } from "./segment-cache-proxy.js";

export {
  buildCompressedSummary,
  hasFinalNote,
  lastAssistantContent,
  RECENT_TURNS_DEFAULT,
  SEGMENT_SUMMARIES_MAX_CHARS,
  trimRecentTurns
};

export type { LoadSegmentSummariesInput, ResolveFollowupContextInput };

export function loadSegmentSummaries(
  input: LoadSegmentSummariesInput = {}
): Promise<string[]> {
  return coreLoadSegmentSummaries({
    ...input,
    loadSummaries: input.loadSummaries ?? segmentCacheProxy.loadSummaries
  });
}

export function resolveFollowupContext(
  input: ResolveFollowupContextInput = {}
): Promise<AiContext | null> {
  const { loadSummaries, ...rest } = input;
  return coreResolveFollowupContext({
    ...rest,
    ...(loadSummaries && loadSummaries !== loadSegmentSummaries ? { loadSummaries } : {}),
    defaultLoadSummaries: input.defaultLoadSummaries ?? segmentCacheProxy.loadSummaries,
    loadStoredSummaries: input.loadStoredSummaries ?? segmentCacheProxy.loadStoredSummaries
  });
}
