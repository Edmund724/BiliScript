export interface AnalysisChapter {
  from: number;
  to: number;
  title: string;
  summary: string;
  missingSummary?: boolean;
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
  communitySupplement?: string[];
  failedRanges?: AnalysisFailureRange[];
  summaryFailed?: boolean;
  source?: OverviewAnalysisSource;
}

export const MAX_ANALYSIS_CHAPTERS = 100;
const MAX_COMMUNITY_SUPPLEMENT_ITEMS = 6;
const MAX_COMMUNITY_SUPPLEMENT_CHARS = 240;
const MAX_OVERVIEW_SUMMARY_CHARS = 2000;
export const MAX_CHAPTER_SUMMARY_CHARS = 4000;

export function isIncompleteOverview(analysis: OverviewAnalysis): boolean {
  return Boolean(analysis.failedRanges?.length || analysis.summaryFailed || analysis.chapters.some(chapter => chapter.missingSummary));
}

export function validateAnalysis(
  analysis: unknown,
  maxSeconds: unknown,
  minSeconds: unknown = 0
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

  const communitySupplement = (Array.isArray(source.communitySupplement) ? source.communitySupplement : [])
    .slice(0, MAX_COMMUNITY_SUPPLEMENT_ITEMS)
    .map((item) => safeString(item, MAX_COMMUNITY_SUPPLEMENT_CHARS))
    .filter(Boolean);

  return {
    summary: safeString(source.summary, MAX_OVERVIEW_SUMMARY_CHARS),
    chapters,
    ...(communitySupplement.length > 0 ? { communitySupplement } : {})
  };
}

export function mergeAnalyses(parts: unknown): OverviewAnalysis {
  const chapters: AnalysisChapter[] = [];
  const seenChapterFrom = new Set<number>();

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
  }

  chapters.sort((a, b) => a.from - b.from);

  return {
    summary: "",
    chapters: chapters.slice(0, MAX_ANALYSIS_CHAPTERS)
  };
}
