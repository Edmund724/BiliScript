import type { SubtitleBodyItem } from "../shared/video-dto.js";

export interface AnalysisChapter {
  from: number;
  to: number;
  title: string;
  summary: string;
  missingSummary?: boolean;
}

export interface AnalysisQuote {
  from: number;
  content: string;
  verbatim?: true;
}

type SourceLines = readonly Pick<SubtitleBodyItem, "from" | "content">[];

export function isSourceQuote({ from, content }: AnalysisQuote, lines: SourceLines): boolean {
  const quote = content.replace(/\s/g, "");
  if (!quote || quote.length > 120) return false;
  let firstLength = 0;
  let source = "";
  for (const line of lines) {
    if (line.from < from) continue;
    if (line.from - from > 30) break;
    source += line.content.replace(/\s/g, "");
    if (Math.floor(line.from) === from) firstLength = source.length;
    if (!firstLength) break;
    const offset = source.indexOf(quote);
    if (offset >= 0 && offset < firstLength) return true;
  }
  return false;
}

export function selectSourceQuote(candidates: AnalysisQuote[], lines: SourceLines): AnalysisQuote[] {
  const selected = candidates.find(quote => isSourceQuote(quote, lines));
  return selected ? [{ ...selected, verbatim: true }] : [];
}

interface AnalysisFailureRange {
  from: number;
  to: number;
}

export type OverviewAnalysisSource = "subtitle" | "native-media";

export interface OverviewAnalysis {
  hasConclusion?: true;
  questions?: string[];
  summary: string;
  chapters: AnalysisChapter[];
  quotes: AnalysisQuote[];
  communitySupplement?: string[];
  failedRanges?: AnalysisFailureRange[];
  summaryFailed?: boolean;
  source?: OverviewAnalysisSource;
}

export const MAX_ANALYSIS_CHAPTERS = 100;
const MAX_ANALYSIS_QUOTES = 50;
const MAX_COMMUNITY_SUPPLEMENT_ITEMS = 6;
const MAX_COMMUNITY_SUPPLEMENT_CHARS = 240;
const MAX_OVERVIEW_SUMMARY_CHARS = 2000;
const MAX_CHAPTER_SUMMARY_CHARS = 600;

export function isIncompleteOverview(analysis: OverviewAnalysis): boolean {
  return Boolean(analysis.failedRanges?.length || analysis.summaryFailed || analysis.chapters.some(chapter => chapter.missingSummary));
}

export function validateAnalysis(
  analysis: unknown,
  maxSeconds: unknown,
  minSeconds: unknown = 0,
  inlineSources?: SourceLines
): OverviewAnalysis {
  const max = Number(maxSeconds);
  const safeMax = Number.isFinite(max) && max > 0 ? max : Number.MAX_SAFE_INTEGER;
  const min = Number(minSeconds);
  const safeMin = Number.isFinite(min) && min > 0 ? min : 0;

  const safeString = (value: unknown, maxLength: number): string =>
    typeof value === "string" ? value.trim().slice(0, maxLength) : "";

  const safeSeconds = (value: unknown): number | null => {
    const seconds = Number(value);
    if (!Number.isFinite(seconds) || seconds < safeMin || seconds > safeMax) {
      return null;
    }
    return Math.floor(seconds);
  };

  const source = analysis && typeof analysis === "object" ? (analysis as Record<string, unknown>) : {};

  const chapters = (Array.isArray(source.chapters) ? source.chapters : [])
    .slice(0, MAX_ANALYSIS_CHAPTERS)
    .map((raw) => {
      const item = raw as { title?: unknown; summary?: unknown; timestampSeconds?: unknown };
      const from = safeSeconds(item?.timestampSeconds);
      const title = safeString(item?.title, 300);
      if (from === null || !title) return null;
      return { from, title, summary: safeString(item?.summary, MAX_CHAPTER_SUMMARY_CHARS) };
    })
    .filter((item): item is { from: number; title: string; summary: string } => item !== null)
    .sort((a, b) => a.from - b.from)
    .map((item, index, list) => {
      const nextItem = list[index + 1];
      return {
        from: item.from,
        to: nextItem !== undefined ? nextItem.from : safeMax,
        title: item.title,
        summary: item.summary
      };
    });

  let hasExcerpt = false;
  const quotes = (Array.isArray(source.keyQuotes) ? source.keyQuotes : [])
    .slice(0, MAX_ANALYSIS_QUOTES)
    .map((raw) => {
      const item = raw as { quote?: unknown; timestampSeconds?: unknown; inline?: unknown };
      const from = safeSeconds(item?.timestampSeconds);
      const content = safeString(item?.quote, 3000);
      if (from === null || !content) return null;
      const quote: AnalysisQuote = { from, content };
      if (!hasExcerpt && inlineSources && item.inline === true && isSourceQuote(quote, inlineSources)) {
        quote.verbatim = true;
        hasExcerpt = true;
      }
      return quote;
    })
    .filter((item): item is AnalysisQuote => item !== null)
    .sort((a, b) => a.from - b.from);

  const communitySupplement = (Array.isArray(source.communitySupplement) ? source.communitySupplement : [])
    .slice(0, MAX_COMMUNITY_SUPPLEMENT_ITEMS)
    .map((item) => safeString(item, MAX_COMMUNITY_SUPPLEMENT_CHARS))
    .filter(Boolean);

  return {
    summary: safeString(source.summary, MAX_OVERVIEW_SUMMARY_CHARS),
    chapters,
    quotes,
    ...(communitySupplement.length > 0 ? { communitySupplement } : {})
  };
}

export function mergeAnalyses(parts: unknown): OverviewAnalysis {
  const chapters: AnalysisChapter[] = [];
  const quotes: AnalysisQuote[] = [];
  const seenChapterFrom = new Set<number>();
  const seenQuoteText = new Set<string>();

  for (const rawPart of Array.isArray(parts) ? parts : []) {
    const part = (rawPart && typeof rawPart === "object" ? rawPart : {}) as Partial<OverviewAnalysis>;
    for (const rawChapter of Array.isArray(part.chapters) ? part.chapters : []) {
      const from = Number(rawChapter?.from);
      if (!Number.isFinite(from) || seenChapterFrom.has(from)) continue;
      seenChapterFrom.add(from);
      chapters.push({
        from: Math.floor(from),
        to: Number(rawChapter?.to) || Math.floor(from),
        title: String(rawChapter?.title ?? "").trim(),
        summary: String(rawChapter?.summary ?? "")
      });
    }
    for (const rawQuote of Array.isArray(part.quotes) ? part.quotes : []) {
      const from = Number(rawQuote?.from);
      const content = String(rawQuote?.content ?? "").trim();
      if (!Number.isFinite(from) || !content || seenQuoteText.has(content)) continue;
      seenQuoteText.add(content);
      quotes.push({ from: Math.floor(from), content });
    }
  }

  chapters.sort((a, b) => a.from - b.from);
  quotes.sort((a, b) => a.from - b.from);

  return {
    summary: "",
    chapters: chapters.slice(0, MAX_ANALYSIS_CHAPTERS),
    quotes: quotes.slice(0, MAX_ANALYSIS_QUOTES)
  };
}

export function groupQuotesIntoChapters(
  chapters: AnalysisChapter[],
  quotes: AnalysisQuote[]
): { grouped: Array<{ chapter: AnalysisChapter; quotes: AnalysisQuote[] }>; orphans: AnalysisQuote[] } {
  const chapterList = (Array.isArray(chapters) ? chapters : []).filter((chapter) =>
    Number.isFinite(Number(chapter?.from))
  );
  const quoteList = (Array.isArray(quotes) ? quotes : []).filter((quote) => Number.isFinite(Number(quote?.from)));

  const grouped = chapterList.map((chapter) => ({ chapter, quotes: [] as AnalysisQuote[] }));
  const orphans: AnalysisQuote[] = [];

  for (const quote of quoteList) {
    const seconds = Number(quote.from);
    let ownerGroup: { chapter: AnalysisChapter; quotes: AnalysisQuote[] } | undefined;
    for (const group of grouped) {
      if (Number(group.chapter.from) <= seconds) ownerGroup = group;
      else break;
    }
    if (ownerGroup) ownerGroup.quotes.push(quote);
    else orphans.push(quote);
  }

  return { grouped, orphans };
}
