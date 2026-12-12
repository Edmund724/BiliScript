import type { Chapter } from "../bilibili/gateway.js";
import { parseClock } from "../shared/clock-text.js";
import type { SiteId } from "../shared/site.js";
import { decodeHtmlEntities } from "../shared/string-utils.js";

const normalizeChaptersCache = new WeakMap<object, Chapter[]>();

const MIN_DESCRIPTION_CHAPTERS = 3;
const MAX_DESCRIPTION_CHAPTER_TITLE_LENGTH = 120;
const MAX_DESCRIPTION_CHAPTER_SECONDS = 24 * 3600;

const LEADING_LIST_PREFIX_RE =
  /^(?:[\s\-*•·>#]+|(?:\d{1,3}[.、)）]|[（(]\d{1,3}[)）]|[\[【]\d{1,3}[\]】])\s*)+/;

const LEADING_TIMESTAMP_RE =
  /^(?:[\[【(（]\s*(\d{1,2}[:：]\d{2}(?:[:：]\d{2})?)\s*[\]】)）](?:\s*[-—–~～]\s*[\[【(（]?\s*\d{1,2}[:：]\d{2}(?:[:：]\d{2})?\s*[\]】)）]?)?[\s\-—–:：|·・、/]*|(\d{1,2}[:：]\d{2}(?:[:：]\d{2})?)(?:\s*[-—–~～]\s*\d{1,2}[:：]\d{2}(?:[:：]\d{2})?)?[\s\-—–:：|·・、/]+)(.+)$/;

const TRAILING_TIMESTAMP_RE =
  /^(.+?)(?:(?:[\s\-—–:：|·・@]+(?:[\[【(（]\s*)?)|(?:\s*[\[【(（]\s*))(\d{1,2}[:：]\d{2}(?:[:：]\d{2})?)(?:\s*[\]】)）])?\s*$/;

const TITLE_EDGE_CONNECTORS_RE = /^[\s\-—–:：|·・、/~～]+|[\s\-—–:：|·・、/~～]+$/g;
const MULTIPART_MARKER_RE =
  /(?:^|[\s\-*•·|【\[（(])P(\d{1,3})(?=$|[\s:：\-—–·.、)）】\]])/i;

export interface ParseDescriptionChaptersOptions {
  duration?: number;
  pageCount?: number;
  pageIndex?: number;
  site?: SiteId;
}

export interface ResolveClipChaptersOptions extends ParseDescriptionChaptersOptions {
  nativeChapters?: unknown[] | null;
  description?: unknown;
}

interface ParsedDescriptionLine {
  from: number;
  title: string;
  rawLine: string;
}

function parseDescriptionClock(raw: string): number | null {
  const normalized = raw.replace(/：/g, ":");
  const seconds = parseClock(normalized);
  if (seconds === null || seconds < 0 || seconds >= MAX_DESCRIPTION_CHAPTER_SECONDS) {
    return null;
  }
  return seconds;
}

function cleanDescriptionChapterTitle(raw: string): string {
  const decoded = decodeHtmlEntities(raw).replace(/\s+/g, " ").trim();
  const stripped = decoded.replace(TITLE_EDGE_CONNECTORS_RE, "").trim();
  if (!stripped) {
    return "";
  }
  return stripped.slice(0, MAX_DESCRIPTION_CHAPTER_TITLE_LENGTH).trim();
}

function parseDescriptionChapterLine(rawLine: string): ParsedDescriptionLine | null {
  const trimmed = rawLine.trim();
  if (!trimmed) {
    return null;
  }

  const withoutPrefix = trimmed.replace(LEADING_LIST_PREFIX_RE, "").trim();
  if (!withoutPrefix) {
    return null;
  }

  const leadingMatch = withoutPrefix.match(LEADING_TIMESTAMP_RE);
  const leadingClock = leadingMatch?.[1] ?? leadingMatch?.[2];
  const leadingTitle = leadingMatch?.[3];
  if (leadingClock && leadingTitle) {
    const from = parseDescriptionClock(leadingClock);
    const title = cleanDescriptionChapterTitle(leadingTitle);
    if (from !== null && title) {
      return { from, title, rawLine: trimmed };
    }
  }

  const trailingMatch = withoutPrefix.match(TRAILING_TIMESTAMP_RE);
  if (trailingMatch && trailingMatch[1] && trailingMatch[2]) {
    const rawTitle = trailingMatch[1];
    if (/(?:https?:\/\/|\w:)$/i.test(rawTitle.trim())) {
      return null;
    }
    const from = parseDescriptionClock(trailingMatch[2]);
    const title = cleanDescriptionChapterTitle(rawTitle);
    if (from !== null && title) {
      return { from, title, rawLine: trimmed };
    }
  }

  return null;
}

function looksLikeMultipartDirectory(
  candidates: readonly ParsedDescriptionLine[],
  pageCount: number
): boolean {
  const partNumbers = new Set<number>();
  let matchedCount = 0;
  for (const item of candidates) {
    const match = item.rawLine.match(MULTIPART_MARKER_RE) ?? item.title.match(MULTIPART_MARKER_RE);
    if (match && match[1]) {
      partNumbers.add(Number(match[1]));
      matchedCount += 1;
    }
  }
  if (partNumbers.size < 2) {
    return false;
  }
  return pageCount > 1 || matchedCount >= Math.ceil(candidates.length / 2);
}

export function parseDescriptionChapters(
  description: unknown,
  options: ParseDescriptionChaptersOptions = {}
): Chapter[] {
  const text = typeof description === "string" ? description : "";
  if (!text.trim()) {
    return [];
  }

  const site = options.site ?? "bilibili";
  const pageCount = Number(options.pageCount || 0) || 0;
  const pageIndex = Number(options.pageIndex || 1) || 1;
  if (site === "bilibili" && pageCount > 1 && pageIndex > 1) {
    return [];
  }

  const duration = Number(options.duration || 0) || 0;
  const hasValidDuration = Number.isFinite(duration) && duration > 0;

  const candidates: ParsedDescriptionLine[] = [];
  for (const line of text.split(/\r?\n/)) {
    const parsed = parseDescriptionChapterLine(line);
    if (parsed) {
      candidates.push(parsed);
    }
  }

  if (candidates.length < MIN_DESCRIPTION_CHAPTERS) {
    return [];
  }

  if (looksLikeMultipartDirectory(candidates, pageCount)) {
    return [];
  }

  for (let i = 0; i < candidates.length; i += 1) {
    const current = candidates[i]!;
    if (hasValidDuration && current.from >= duration) {
      return [];
    }
    if (i > 0 && current.from <= candidates[i - 1]!.from) {
      return [];
    }
  }

  return candidates.map((item, idx) => {
    const next = candidates[idx + 1];
    const to = next
      ? next.from
      : hasValidDuration && duration > item.from
        ? duration
        : item.from;
    return {
      title: item.title,
      from: item.from,
      to,
      source: "description"
    };
  });
}

export function resolveClipChapters(options: ResolveClipChaptersOptions): Chapter[] {
  const native = normalizeChapters(options.nativeChapters);
  if (native.length > 0) {
    return native.map((item) => ({
      ...item,
      source: "native"
    }));
  }
  return parseDescriptionChapters(options.description, options);
}

export function normalizeChapters(chapters: unknown[] | null | undefined): Chapter[] {
  if (Array.isArray(chapters)) {
    const cached = normalizeChaptersCache.get(chapters);
    if (cached) {
      return cached;
    }
    const normalized = normalizeChaptersUncached(chapters);
    normalizeChaptersCache.set(chapters, normalized);
    return normalized;
  }
  return normalizeChaptersUncached(chapters || []);
}

function normalizeChaptersUncached(chapters: unknown[]): Chapter[] {
  const normalized = chapters
    .flatMap((item): Chapter[] => {
      if (typeof item !== "object" || item === null) {
        return [];
      }
      const title = "title" in item ? String(item.title || "").trim() : "";
      const from = "from" in item ? Number(item.from || 0) || 0 : 0;
      if (!title || from < 0) {
        return [];
      }
      const to = "to" in item ? Number(item.to || 0) || 0 : 0;
      const source = "source" in item ? String(item.source || "") : "";
      return [{ title, from, to, source }];
    })
    .sort((a, b) => a.from - b.from);

  const unique: Chapter[] = [];
  const seen = new Set<string>();
  normalized.forEach((item) => {
    const key = `${Math.floor(item.from * 10)}|${item.title.toLowerCase()}`;
    if (seen.has(key)) {
      return;
    }
    seen.add(key);
    unique.push(item);
  });

  return unique;
}
