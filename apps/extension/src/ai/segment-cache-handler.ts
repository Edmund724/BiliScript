import { defineStorageMessageFamily } from "@biliscript/core/settings/storage-message-family";
import { resolveDirectSubtitleStore } from "../subtitle/direct-store.js";
import type { SubtitleIdbStore } from "../subtitle/idb-store.js";
import { parseVideoRef } from "@biliscript/core/shared/video-ref";
import type { SiteId } from "@biliscript/reader/shared/site";
import {
  createSegmentCacheStoreOps,
  segmentCacheKeyStringFields
} from "./segment-cache.js";
import type {
  SegmentCacheMessage,
  SegmentCacheResponse,
  SegmentCacheResponseMap
} from "../shared/messaging-protocol.js";

function resolveContextSite(context: unknown, explicitSite: unknown): SiteId | unknown {
  if (explicitSite !== undefined && explicitSite !== null && String(explicitSite).trim() !== "") {
    return explicitSite;
  }
  const ref = parseVideoRef(context);
  if (!ref) {
    return undefined;
  }
  switch (ref.site) {
    case "bilibili":
      return "bilibili";
    case "youtube":
      return "youtube";
    default: {
      const _exhaustive: never = ref;
      return _exhaustive;
    }
  }
}

export interface SegmentCacheHandlerOptions {
  store?: SubtitleIdbStore;
  resolveVideoCacheMaxBytes?: () => Promise<number>;
}

export function createSegmentCacheHandler(
  options: SegmentCacheHandlerOptions = {}
): (
  message: SegmentCacheMessage,
  sender: unknown,
  sendResponse: (response: SegmentCacheResponse) => void
) => void {
  const getStore = () => options.store ?? resolveDirectSubtitleStore();
  const ops = createSegmentCacheStoreOps(getStore);
  let maxBytesSynced = false;
  let syncMaxBytesPromise: Promise<void> | null = null;

  async function ensureVideoCacheMaxBytesSynced(): Promise<void> {
    const resolveMaxBytes = options.resolveVideoCacheMaxBytes;
    if (maxBytesSynced || typeof resolveMaxBytes !== "function") return;
    if (!syncMaxBytesPromise) {
      syncMaxBytesPromise = (async () => {
        try {
          const bytes = await resolveMaxBytes();
          if (Number.isFinite(bytes) && bytes > 0) getStore().syncVideoCacheMaxBytes(bytes);
          maxBytesSynced = true;
        } catch {
        } finally {
          syncMaxBytesPromise = null;
        }
      })();
    }
    await syncMaxBytesPromise;
  }

  return defineStorageMessageFamily<SegmentCacheMessage, SegmentCacheResponse, SegmentCacheResponseMap>({
    type: "segment-cache",
    unknownOpText: "不支持的段缓存操作：",
    ops: {
      "load-summary": async (message) => {
        const key = ops.buildSegmentSummaryCacheKey(message.context, message.segmentIndex, message.budgetScale);
        return { ok: true, summary: await ops.loadSegmentSummary(key) };
      },
      "save-summary": async (message) => {
        await ensureVideoCacheMaxBytesSynced();
        const fields = segmentCacheKeyStringFields(message.context);
        const key = ops.buildSegmentSummaryCacheKey(message.context, message.segmentIndex, message.budgetScale);
        const result = await ops.saveSegmentSummary(key, String(message.summary ?? ""), {
          bvid: fields.bvid,
          cid: fields.cid,
          site: resolveContextSite(message.context, message.context?.site)
        });
        return result.ok ? { ok: true } : { ok: false, error: String(result.error || "段缓存小结写入失败") };
      },
      "load-summaries": async (message) => {
        const indexes = Array.isArray(message.segmentIndexes) ? message.segmentIndexes : [];
        const keys = indexes.map((segmentIndex) =>
          ops.buildSegmentSummaryCacheKey(message.context, segmentIndex, message.budgetScale)
        );
        return { ok: true, summaries: await ops.loadSegmentSummariesByKeys(keys) };
      },
      "load-stored-summaries": async (message) => {
        const summaries = await ops.loadStoredSegmentSummaries({
          ...segmentCacheKeyStringFields(message.context),
          site: resolveContextSite(message.context, message.context?.site),
          budgetScale: message.budgetScale
        });
        return { ok: true, summaries };
      },
      "load-l1-index": async (message) => {
        const l1Index = await ops.loadStoredL1Index({
          ...segmentCacheKeyStringFields(message.context),
          site: resolveContextSite(message.context, message.context?.site)
        });
        return { ok: true, l1Index };
      }
    }
  });
}
