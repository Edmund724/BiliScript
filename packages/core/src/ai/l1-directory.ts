import { formatClock, shouldUseHoursForRange } from "../shared/clock-text.js";
import { truncateWithEllipsis } from "../shared/text-primitives.js";
import { buildSubtitleSourceKey } from "../subtitle/source-key.js";
import { estimateCompactPromptTokens, normalizeL0SubtitleLines, tokenizeLexicalText } from "./l0-bm25.js";
export { estimateCompactPromptTokens };
import type { AnalysisChapter, OverviewAnalysis } from "./analysis-validate.js";
import type { OutlineChapter } from "../shared/chapter-outline.js";
import type {
  L0SubtitleLine,
  L1ChapterNode,
  L1VideoIndexCacheRecord
} from "./long-video-hybrid-types.js";

import {
  DEFAULT_L1_MEMORY_MAX_ENTRIES,
  L1_INDEX_CACHE_PREFIX,
  L1_INDEX_SCHEMA_VERSION,
  findL1ChapterForTime,
  isL1ChapterNode,
  isL1VideoIndexCacheRecord,
  isL1VideoIndexRecordShape,
  parseL1VideoIndexCacheRecord,
  unwrapL1IndexEnvelope,
  type RawL1VideoIndexRecord
} from "./l1-index-schema.js";
export {
  DEFAULT_L1_MEMORY_MAX_ENTRIES,
  L1_INDEX_CACHE_PREFIX,
  L1_INDEX_SCHEMA_VERSION,
  findL1ChapterForTime,
  isL1ChapterNode,
  isL1VideoIndexCacheRecord,
  isL1VideoIndexRecordShape,
  parseL1VideoIndexCacheRecord,
  unwrapL1IndexEnvelope
};
export type { RawL1VideoIndexRecord };

export const DEFAULT_L1_PROMPT_MAX_TOKENS = 1200;
export const DEFAULT_L1_PROMPT_MAX_CHARS = 1200;

export interface L1ChapterInput {
  from?: unknown;
  to?: unknown;
  seconds?: unknown;
  title?: unknown;
  summary?: unknown;
  coreThesis?: unknown;
  keyEntities?: ReadonlyArray<unknown>;
  missingSummary?: unknown;
}

export interface BuildL1VideoIndexInput {
  bvid: string;
  cid: string;
  subtitleId?: unknown;
  subtitleUrl?: unknown;
  subtitleLang?: unknown;
  subtitleSignature: string;
  videoDuration?: number;
  globalSummary?: string;
  lines?: ReadonlyArray<{ from?: unknown; to?: unknown; content?: unknown; lineNumber?: unknown }>;
  chapters?: ReadonlyArray<L1ChapterInput | OutlineChapter | AnalysisChapter>;
  overviewAnalysis?: OverviewAnalysis | null;
  now?: number;
}

function resolveChapterFromSeconds(raw: L1ChapterInput | OutlineChapter | AnalysisChapter): number | null {
  const candidate =
    "from" in raw && raw.from !== undefined
      ? Number(raw.from)
      : "seconds" in raw
        ? Number(raw.seconds)
        : NaN;
  if (!Number.isFinite(candidate) || candidate < 0) {
    return null;
  }
  return Math.floor(candidate);
}

function resolveEndSeconds(
  lines: readonly L0SubtitleLine[],
  videoDuration: unknown,
  chapters: ReadonlyArray<{ from: number; to?: number }>
): number {
  const dur = Number(videoDuration);
  const lastLine = lines[lines.length - 1];
  const lastLineTo = lastLine ? Math.max(0, Math.ceil(lastLine.to)) : 0;
  const lastChapterTo = chapters.reduce((max, ch) => Math.max(max, Number(ch.to) || 0, ch.from), 0);
  return Math.max(Number.isFinite(dur) && dur > 0 ? Math.floor(dur) : 0, lastLineTo, lastChapterTo);
}

function extractFallbackEntities(title: string, coreThesis: string, maxEntities = 5): string[] {
  const tokens = [...tokenizeLexicalText(title), ...tokenizeLexicalText(coreThesis)];
  const unique: string[] = [];
  const seen = new Set<string>();
  for (const token of tokens) {
    if (token.length < 2 || seen.has(token)) {
      continue;
    }
    seen.add(token);
    unique.push(token);
    if (unique.length >= maxEntities) {
      break;
    }
  }
  return unique;
}

function findLineNumberRangeForChapter(
  lines: readonly L0SubtitleLine[],
  from: number,
  to: number,
  isLastChapter: boolean
): { startLineNumber?: number; endLineNumber?: number } {
  if (lines.length === 0) {
    return {};
  }
  let startLineNumber: number | undefined;
  let endLineNumber: number | undefined;
  for (const line of lines) {
    const inRange = isLastChapter ? line.from >= from && line.from <= to : line.from >= from && line.from < to;
    if (inRange) {
      if (startLineNumber === undefined) {
        startLineNumber = line.lineNumber;
      }
      endLineNumber = line.lineNumber;
    }
  }
  return startLineNumber !== undefined && endLineNumber !== undefined ? { startLineNumber, endLineNumber } : {};
}

export function buildL1VideoIndex(input: BuildL1VideoIndexInput): L1VideoIndexCacheRecord {
  const now = Number.isFinite(Number(input.now)) ? Math.floor(Number(input.now)) : Date.now();
  const lines = normalizeL0SubtitleLines(input.lines);
  const overview = input.overviewAnalysis ?? null;

  const rawChapters = input.chapters ?? overview?.chapters ?? [];
  const globalSummary = String(input.globalSummary ?? overview?.summary ?? "").trim();

  const parsedChapters: Array<{
    from: number;
    explicitTo?: number;
    title: string;
    coreThesis: string;
    keyEntities: string[];
    missingSummary?: boolean;
  }> = [];
  const seenFrom = new Set<number>();

  for (const raw of rawChapters) {
    if (!raw || typeof raw !== "object") {
      continue;
    }
    const from = resolveChapterFromSeconds(raw);
    const title = String(raw.title ?? "").trim();
    if (from === null || !title || seenFrom.has(from)) {
      continue;
    }
    seenFrom.add(from);
    const rawTo = "to" in raw ? Number(raw.to) : NaN;
    const explicitTo = Number.isFinite(rawTo) && rawTo > from ? Math.floor(rawTo) : undefined;
    const rawCoreThesis = "coreThesis" in raw ? raw.coreThesis : undefined;
    const rawSummary = "summary" in raw ? raw.summary : undefined;
    const coreThesis = String(rawCoreThesis ?? rawSummary ?? "").trim();
    const rawKeyEntities = "keyEntities" in raw ? raw.keyEntities : undefined;
    const explicitEntities = Array.isArray(rawKeyEntities)
      ? rawKeyEntities
          .map((item) => String(item ?? "").trim())
          .filter(Boolean)
      : [];
    const keyEntities =
      explicitEntities.length > 0 ? [...new Set(explicitEntities)] : extractFallbackEntities(title, coreThesis);
    const missingSummary = "missingSummary" in raw && raw.missingSummary === true ? true : undefined;

    parsedChapters.push({
      from,
      ...(explicitTo !== undefined ? { explicitTo } : {}),
      title,
      coreThesis,
      keyEntities,
      ...(missingSummary !== undefined ? { missingSummary } : {})
    });
  }

  parsedChapters.sort((a, b) => a.from - b.from);
  const endSeconds = resolveEndSeconds(lines, input.videoDuration, parsedChapters);

  const chapters: L1ChapterNode[] = parsedChapters.map((item, idx) => {
    const nextChapter = parsedChapters[idx + 1];
    const nextFrom = nextChapter !== undefined ? nextChapter.from : null;
    const to =
      item.explicitTo !== undefined
        ? item.explicitTo
        : nextFrom !== null && nextFrom > item.from
          ? nextFrom
          : Math.max(item.from, endSeconds);
    const lineRange = findLineNumberRangeForChapter(lines, item.from, to, idx === parsedChapters.length - 1);
    return {
      chapterIndex: idx,
      title: item.title,
      from: item.from,
      to,
      coreThesis: item.coreThesis,
      keyEntities: item.keyEntities,
      ...lineRange,
      ...(item.missingSummary ? { missingSummary: true } : {})
    };
  });

  return {
    schemaVersion: L1_INDEX_SCHEMA_VERSION,
    bvid: String(input.bvid || "").trim(),
    cid: String(input.cid || "").trim(),
    sourceKey: buildSubtitleSourceKey(input.subtitleId, input.subtitleUrl, input.subtitleLang),
    subtitleSignature: String(input.subtitleSignature || "").trim(),
    videoDuration: endSeconds,
    lineCount: lines.length,
    globalSummary,
    chapters,
    createdAt: now,
    updatedAt: now
  };
}

export interface SerializeL1PromptOptions {
  maxTokens?: number;
  maxChars?: number;
}

function clampSingleLine(text: string, maxLen: number): string {
  return truncateWithEllipsis(text, maxLen, { singleLine: true });
}

function formatChapterRange(from: number, to: number, withHours: boolean): string {
  const hours = withHours ? "always" : "never";
  return `[${formatClock(from, { hours })}-${formatClock(Math.max(from, to), { hours })}]`;
}

function renderPromptLines(
  globalSummary: string,
  chapterLines: string[],
  summaryMaxLen: number
): string {
  const parts: string[] = [];
  if (globalSummary) {
    parts.push(`全片简介：${clampSingleLine(globalSummary, summaryMaxLen)}`);
  }
  if (chapterLines.length > 0) {
    parts.push(`章节目录：\n${chapterLines.join("\n")}`);
  }
  return parts.join("\n");
}

function fitsBudget(text: string, maxChars: number, maxTokens: number): boolean {
  return text.length <= maxChars && estimateCompactPromptTokens(text) <= maxTokens;
}

export function serializeL1DirectoryPrompt(
  index: Pick<L1VideoIndexCacheRecord, "globalSummary" | "chapters" | "videoDuration"> | null | undefined,
  options: SerializeL1PromptOptions = {}
): string {
  if (!index) {
    return "";
  }
  const maxTokens = Math.max(64, Math.floor(Number(options.maxTokens ?? DEFAULT_L1_PROMPT_MAX_TOKENS) || DEFAULT_L1_PROMPT_MAX_TOKENS));
  const maxChars = Math.max(64, Math.floor(Number(options.maxChars ?? DEFAULT_L1_PROMPT_MAX_CHARS) || DEFAULT_L1_PROMPT_MAX_CHARS));
  const chapters = Array.isArray(index.chapters) ? index.chapters : [];
  const globalSummary = String(index.globalSummary ?? "").trim();
  if (!globalSummary && chapters.length === 0) {
    return "";
  }

  const maxEnd = chapters.reduce((max, ch) => Math.max(max, ch.to, ch.from), Number(index.videoDuration) || 0);
  const withHours = shouldUseHoursForRange(0, maxEnd);

  const tier1 = renderPromptLines(
    globalSummary,
    chapters.map((ch) => {
      const range = formatChapterRange(ch.from, ch.to, withHours);
      const segments = [`${range} ${clampSingleLine(ch.title, 48)}`];
      if (ch.coreThesis) {
        segments.push(clampSingleLine(ch.coreThesis, 64));
      }
      if (ch.keyEntities.length > 0) {
        segments.push(`词:${ch.keyEntities.slice(0, 3).join("/")}`);
      }
      return segments.join(" | ");
    }),
    180
  );
  if (fitsBudget(tier1, maxChars, maxTokens)) {
    return tier1;
  }

  const tier2 = renderPromptLines(
    globalSummary,
    chapters.map((ch) => {
      const range = formatChapterRange(ch.from, ch.to, withHours);
      const segments = [`${range} ${clampSingleLine(ch.title, 36)}`];
      if (ch.coreThesis) {
        segments.push(clampSingleLine(ch.coreThesis, 36));
      }
      if (ch.keyEntities.length > 0) {
        segments.push(`词:${ch.keyEntities.slice(0, 2).join("/")}`);
      }
      return segments.join(" | ");
    }),
    120
  );
  if (fitsBudget(tier2, maxChars, maxTokens)) {
    return tier2;
  }

  const tier3 = renderPromptLines(
    globalSummary,
    chapters.map((ch) => `${formatChapterRange(ch.from, ch.to, withHours)} ${clampSingleLine(ch.title, 32)}`),
    90
  );
  if (fitsBudget(tier3, maxChars, maxTokens)) {
    return tier3;
  }

  const summaryPrefix = globalSummary ? `全片简介：${clampSingleLine(globalSummary, 72)}\n` : "";
  const header = `${summaryPrefix}章节目录：\n`;
  const effectiveLimit = Math.min(maxChars, maxTokens);
  const availableBudget = Math.max(32, effectiveLimit - header.length);
  let targetBuckets = Math.max(1, Math.min(chapters.length, Math.floor(availableBudget / 32)));

  let candidate = "";
  while (targetBuckets >= 1) {
    const bucketSize = Math.ceil(chapters.length / targetBuckets);
    const bucketLines: string[] = [];
    for (let i = 0; i < chapters.length; i += bucketSize) {
      const slice = chapters.slice(i, i + bucketSize);
      const first = slice[0];
      const last = slice[slice.length - 1];
      if (!first || !last) continue;
      const range = formatChapterRange(first.from, last.to, withHours);
      const titlePreview =
        slice.length === 1
          ? clampSingleLine(first.title, 26)
          : `${clampSingleLine(first.title, 14)}…(+${slice.length - 1}章)`;
      bucketLines.push(`${range} ${titlePreview}`);
    }
    candidate = `${header}${bucketLines.join("\n")}`;
    if (fitsBudget(candidate, maxChars, maxTokens) || targetBuckets === 1) {
      break;
    }
    targetBuckets = Math.max(1, Math.floor(targetBuckets * 0.75));
  }

  if (!fitsBudget(candidate, maxChars, maxTokens)) {
    return clampSingleLine(candidate, effectiveLimit);
  }
  return candidate;
}
