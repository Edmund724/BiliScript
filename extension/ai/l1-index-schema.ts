import type { L1VideoIndexCacheRecord } from "./long-video-hybrid-types.js";

export const L1_INDEX_CACHE_PREFIX = "biliscript_lvs_l1_index_";
export const L1_INDEX_SCHEMA_VERSION = 1;

export function isL1VideoIndexCacheRecord(value: unknown): value is L1VideoIndexCacheRecord {
  if (!value || typeof value !== "object") {
    return false;
  }
  const rec = value as Partial<L1VideoIndexCacheRecord>;
  return (
    typeof rec.schemaVersion === "number" &&
    rec.schemaVersion === L1_INDEX_SCHEMA_VERSION &&
    typeof rec.bvid === "string" &&
    typeof rec.cid === "string" &&
    typeof rec.sourceKey === "string" &&
    typeof rec.subtitleSignature === "string" &&
    typeof rec.globalSummary === "string" &&
    Array.isArray(rec.chapters) &&
    Array.isArray(rec.quotes)
  );
}

export function unwrapL1IndexEnvelope(raw: unknown): L1VideoIndexCacheRecord | null {
  if (!raw || typeof raw !== "object") {
    return null;
  }
  const candidate = (raw as { index?: unknown }).index;
  return isL1VideoIndexCacheRecord(candidate) ? candidate : null;
}
