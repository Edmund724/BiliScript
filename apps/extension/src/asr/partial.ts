import { readAsrFailureSummary } from "@biliscript/core/asr/protocol";
import { getAsrFailureNotice, reasonFromFailureKind } from "@biliscript/core/settings/asr-failure-notice";
import type { AsrPartialResult } from "@biliscript/reader/state/page-state";
import type { AsrPipelineOutcome } from "./pipeline.js";

export function incompleteAsrNotice(outcome: AsrPipelineOutcome, cacheKey: string): AsrPartialResult | null {
  const { failedChunks, skippedSegments, retry } = outcome;
  if (skippedSegments) {
    return { failedChunks, message: `有 ${skippedSegments} 段音频解码失败，字幕不完整。请检查网络后重新抓取。` };
  }
  if (!failedChunks) return null;
  const failure = readAsrFailureSummary(outcome);
  const ranges = failure?.failedRanges?.slice(0, 3).join("、");
  const cause = failure ? getAsrFailureNotice(reasonFromFailureKind(failure.kind)).cause : "";
  const message = `转写不完整${ranges ? `（${ranges}）` : ""}。${cause}`;
  if (!retry || !cacheKey) {
    return { failedChunks, message: `${message}无法定位缺失分片，请检查转写设置后重新抓取。` };
  }
  return { failedChunks, message, retryId: crypto.randomUUID(), local: { cacheKey, ...retry } };
}
