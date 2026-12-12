import type { L1ChapterNode, L1QuoteRef, L1VideoIndexCacheRecord } from "./long-video-hybrid-types.js";

export const L1_INDEX_CACHE_PREFIX = "biliscript_lvs_l1_index_";
export const L1_INDEX_SCHEMA_VERSION = 1;
export const DEFAULT_L1_MEMORY_MAX_ENTRIES = 16;

export interface RawL1VideoIndexRecord {
  schemaVersion: number;
  bvid: string;
  cid: string;
  sourceKey: string;
  subtitleSignature: string;
  globalSummary: string;
  chapters: readonly unknown[];
  quotes: readonly unknown[];
  videoDuration?: unknown;
  lineCount?: unknown;
  createdAt?: unknown;
  updatedAt?: unknown;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((item) => typeof item === "string");
}

function isNumberArray(value: unknown): value is number[] {
  return Array.isArray(value) && value.every(isFiniteNumber);
}

export function isL1ChapterNode(value: unknown): value is L1ChapterNode {
  if (!isPlainObject(value)) {
    return false;
  }
  return (
    isFiniteNumber(value.chapterIndex) &&
    typeof value.title === "string" &&
    isFiniteNumber(value.from) &&
    isFiniteNumber(value.to) &&
    typeof value.coreThesis === "string" &&
    isStringArray(value.keyEntities) &&
    isNumberArray(value.quoteLineNumbers) &&
    (value.startLineNumber === undefined || isFiniteNumber(value.startLineNumber)) &&
    (value.endLineNumber === undefined || isFiniteNumber(value.endLineNumber)) &&
    (value.missingSummary === undefined || typeof value.missingSummary === "boolean")
  );
}

export function isL1QuoteRef(value: unknown): value is L1QuoteRef {
  if (!isPlainObject(value)) {
    return false;
  }
  return (
    isFiniteNumber(value.from) &&
    typeof value.content === "string" &&
    isFiniteNumber(value.lineNumber) &&
    (value.chapterIndex === undefined || isFiniteNumber(value.chapterIndex))
  );
}

export function isL1VideoIndexRecordShape(value: unknown): value is RawL1VideoIndexRecord {
  if (!isPlainObject(value)) {
    return false;
  }
  return (
    value.schemaVersion === L1_INDEX_SCHEMA_VERSION &&
    typeof value.bvid === "string" &&
    typeof value.cid === "string" &&
    typeof value.sourceKey === "string" &&
    typeof value.subtitleSignature === "string" &&
    typeof value.globalSummary === "string" &&
    Array.isArray(value.chapters) &&
    Array.isArray(value.quotes)
  );
}

export function isL1VideoIndexCacheRecord(value: unknown): value is L1VideoIndexCacheRecord {
  if (!isL1VideoIndexRecordShape(value)) {
    return false;
  }
  return (
    isFiniteNumber(value.videoDuration) &&
    isFiniteNumber(value.lineCount) &&
    isFiniteNumber(value.createdAt) &&
    isFiniteNumber(value.updatedAt) &&
    value.chapters.every(isL1ChapterNode) &&
    value.quotes.every(isL1QuoteRef)
  );
}

export function parseL1VideoIndexCacheRecord(value: unknown): L1VideoIndexCacheRecord | null {
  if (isL1VideoIndexCacheRecord(value)) {
    return value;
  }
  if (!isL1VideoIndexRecordShape(value)) {
    return null;
  }
  const chapters = value.chapters.filter(isL1ChapterNode);
  const quotes = value.quotes.filter(isL1QuoteRef);
  const inferredDuration = chapters.reduce((max, chapter) => Math.max(max, chapter.to, chapter.from), 0);
  const videoDuration = isFiniteNumber(value.videoDuration) ? value.videoDuration : inferredDuration;
  const lineCount = isFiniteNumber(value.lineCount) ? value.lineCount : 0;
  const updatedAt = isFiniteNumber(value.updatedAt) ? value.updatedAt : 0;
  const createdAt = isFiniteNumber(value.createdAt) ? value.createdAt : 0;
  return {
    schemaVersion: L1_INDEX_SCHEMA_VERSION,
    bvid: value.bvid,
    cid: value.cid,
    sourceKey: value.sourceKey,
    subtitleSignature: value.subtitleSignature,
    videoDuration,
    lineCount,
    globalSummary: value.globalSummary,
    chapters,
    quotes,
    createdAt,
    updatedAt
  };
}

export function unwrapL1IndexEnvelope(raw: unknown): L1VideoIndexCacheRecord | null {
  if (!isPlainObject(raw)) {
    return null;
  }
  return parseL1VideoIndexCacheRecord(raw.index);
}

export function findL1ChapterForTime(
  chapters: readonly L1ChapterNode[] | null | undefined,
  seconds: number
): L1ChapterNode | null {
  if (!Array.isArray(chapters) || chapters.length === 0 || !Number.isFinite(seconds)) {
    return null;
  }
  const target = Math.max(0, seconds);
  for (let i = 0; i < chapters.length; i += 1) {
    const ch = chapters[i];
    if (!ch) continue;
    const isLast = i === chapters.length - 1;
    if (target >= ch.from && (isLast ? target <= Math.max(ch.to, ch.from) : target < ch.to)) {
      return ch;
    }
  }
  let candidate: L1ChapterNode | null = null;
  for (const ch of chapters) {
    if (ch.from <= target) {
      candidate = ch;
    } else {
      break;
    }
  }
  return candidate;
}
