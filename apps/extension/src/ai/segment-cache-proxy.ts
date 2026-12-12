import type {
  SegmentCacheMessage,
  SegmentCacheResponseMap
} from "../shared/messaging-protocol.js";
import type { L1VideoIndexCacheRecord } from "@biliscript/core/ai/long-video-hybrid-types";
import { projectSegmentCacheContext, type SegmentCacheContextFields } from "@biliscript/core/ai/segment-cache-key-fields";

export interface SegmentCacheOps {
  loadSummary(input: { context?: SegmentCacheContextFields | null; segmentIndex?: number | string; budgetScale?: unknown }): Promise<string | null>;
  loadSummaries(input: { context?: SegmentCacheContextFields | null; segmentIndexes?: Array<number | string>; budgetScale?: unknown }): Promise<(string | null)[]>;
  loadStoredSummaries(input: { context?: SegmentCacheContextFields | null; budgetScale?: unknown }): Promise<string[]>;
  saveSummary(input: { context?: SegmentCacheContextFields | null; segmentIndex?: number | string; budgetScale?: unknown; summary: string }): Promise<{ ok: boolean; error?: unknown }>;
}

export type SegmentCacheReadOps = Pick<SegmentCacheOps, "loadSummary" | "loadSummaries" | "loadStoredSummaries">;

async function segmentCacheRequest<M extends SegmentCacheMessage>(
  message: M
): Promise<SegmentCacheResponseMap[M["op"]]> {
  try {
    const response = (await chrome.runtime.sendMessage(message)) as
      | SegmentCacheResponseMap[M["op"]]
      | undefined;
    return response ?? { ok: false, error: "段缓存消息无回执" };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) };
  }
}

export const segmentCacheProxy: SegmentCacheOps = {
  async loadSummary({ context, segmentIndex, budgetScale }) {
    const response = await segmentCacheRequest({
      type: "segment-cache",
      op: "load-summary",
      context: projectSegmentCacheContext(context),
      ...(segmentIndex !== undefined ? { segmentIndex } : {}),
      budgetScale
    });
    if (!response.ok) {
      return null;
    }
    return typeof response.summary === "string" ? response.summary : null;
  },
  async loadSummaries({ context, segmentIndexes, budgetScale }) {
    const response = await segmentCacheRequest({
      type: "segment-cache",
      op: "load-summaries",
      context: projectSegmentCacheContext(context),
      ...(segmentIndexes !== undefined ? { segmentIndexes } : {}),
      budgetScale
    });
    if (!response.ok || !Array.isArray(response.summaries)) {
      return [];
    }
    return response.summaries;
  },
  async loadStoredSummaries({ context, budgetScale }) {
    const response = await segmentCacheRequest({
      type: "segment-cache",
      op: "load-stored-summaries",
      context: projectSegmentCacheContext(context),
      budgetScale
    });
    if (!response.ok || !Array.isArray(response.summaries)) {
      return [];
    }
    return response.summaries.filter((item): item is string => typeof item === "string");
  },
  async saveSummary({ context, segmentIndex, budgetScale, summary }) {
    const response = await segmentCacheRequest({
      type: "segment-cache",
      op: "save-summary",
      context: projectSegmentCacheContext(context),
      ...(segmentIndex !== undefined ? { segmentIndex } : {}),
      budgetScale,
      summary
    });
    return response.ok ? { ok: true } : { ok: false, error: response.error };
  }
};

export async function loadL1IndexViaProxy(input: { context?: SegmentCacheContextFields | null }): Promise<L1VideoIndexCacheRecord | null> {
  const response = await segmentCacheRequest({
    type: "segment-cache",
    op: "load-l1-index",
    context: projectSegmentCacheContext(input.context)
  });
  if (!response.ok || !response.l1Index) {
    return null;
  }
  return response.l1Index;
}
