import {
  buildProgressNotice,
  buildSkippedSegmentsNotice,
  formatMissingSegmentPlaceholder,
  formatSegmentTimeRange,
  orchestrateMapReduce as coreOrchestrateMapReduce,
  type FailedSegmentRecord,
  type MapReduceContext,
  type MapReduceResult,
  type OrchestrateMapReduceInput
} from "@biliscript/core/ai/map-reduce";
import { chatCompletion } from "./completion.js";
import { segmentCacheProxy } from "./segment-cache-proxy.js";

export {
  buildProgressNotice,
  buildSkippedSegmentsNotice,
  formatMissingSegmentPlaceholder,
  formatSegmentTimeRange
};

export type {
  FailedSegmentRecord,
  MapReduceContext,
  MapReduceResult,
  OrchestrateMapReduceInput
};

export function orchestrateMapReduce(
  input: OrchestrateMapReduceInput
): Promise<MapReduceResult> {
  return coreOrchestrateMapReduce({
    ...input,
    chatCompletion: input.chatCompletion ?? chatCompletion,
    segmentCache: input.segmentCache ?? segmentCacheProxy
  });
}
