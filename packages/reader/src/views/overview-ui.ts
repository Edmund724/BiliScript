import { isElementNode } from "../shared/cross-doc.js";
import type { AnalysisChapter, AnalysisQuote, OverviewAnalysis } from "@biliscript/core/ai/analysis-validate";
import { shouldShowHoursInNote } from "@biliscript/core/notes/section-lines";
import { formatClock } from "@biliscript/core/shared/clock-text";
import { hasAnyOverviewAiSection, normalizeOverviewAiSections, type OverviewAiSections } from "@biliscript/core/shared/overview-sections";
import { escapeHtml } from "@biliscript/core/shared/string-utils";
import { normalizeChapterSource, type ChapterSource } from "@biliscript/core/shared/video-dto";
import { normalizeChapters } from "@biliscript/core/subtitle/chapters";
import { state } from "../state/page-state.js";
import { renderUiIcon } from "../ui/icon-registry.js";
import { speechButton } from "../ui/speech-button.js";
import { chapterBodyHtml } from "./overview-article.js";
import { READING_RESET_ICON, READING_SHARE_ICON } from "../ui/reading-icons.js";

export function getClipBody(): { from: number; to: number; content: string }[] {
  return Array.isArray(state.clip.subtitleBody) ? state.clip.subtitleBody : [];
}

export interface ZeroTokenChapterSkeleton {
  chapters: AnalysisChapter[];
  source: ChapterSource;
  heading: string;
}

export function resolveZeroTokenChapterSkeleton(precision: "seconds" | "milliseconds" = "seconds"): ZeroTokenChapterSkeleton | null {
  const sharedChapters = normalizeChapters(state.clip.chapters);
  if (sharedChapters.length === 0) {
    return null;
  }

  const body = getClipBody();
  const time = (value: number) => precision === "seconds" ? Math.floor(value) : value;
  const durationNum = time(Number(state.clip.videoDuration) || 0);
  const lastBodyTo =
    body.length > 0
      ? time(Number(body[body.length - 1]?.to ?? body[body.length - 1]?.from) || 0)
      : 0;
  const endSeconds = Math.max(durationNum, lastBodyTo, 0);

  const source = normalizeChapterSource(sharedChapters[0]?.source);
  const chapters: AnalysisChapter[] = sharedChapters.map((item, idx) => {
    const from = time(item.from);
    const next = sharedChapters[idx + 1];
    const nextFrom = next ? time(next.from) : null;
    const explicitTo = time(item.to);
    const to =
      explicitTo > from
        ? explicitTo
        : nextFrom !== null && nextFrom > from
          ? nextFrom
          : Math.max(from, endSeconds);
    return {
      from,
      to,
      title: item.title,
      summary: ""
    };
  });
  return {
    chapters,
    source,
    heading: source === "description" ? "简介时间轴" : "视频分段"
  };
}

export function buildChapterSkeletonSectionHtml(skeleton: ZeroTokenChapterSkeleton): string {
  const withHours = shouldShowHoursInNote(state.clip, getClipBody());
  const chapterBlocks = skeleton.chapters.map((item) => chapterHtml(item, withHours, false)).join("");
  return `
    <section class="biliscript-reading-ov-section biliscript-reading-ov-skeleton" data-overview-section="chapters" data-chapter-skeleton="1" data-chapter-source="${skeleton.source}">
      <div class="biliscript-reading-ov-h">${escapeHtml(skeleton.heading)}</div>
      ${chapterBlocks}
    </section>
  `;
}

interface OverviewResultSnapshot {
  readonly phase: "ready" | "generating" | "partial" | "cancelled" | "error";
  readonly analysis: OverviewAnalysis;
  readonly sections?: OverviewAiSections;
  readonly aiChapters: boolean;
}

export function buildResultSectionsHtml(snapshot: OverviewResultSnapshot): string {
  const analysis = snapshot.analysis;

  const sections = normalizeOverviewAiSections(snapshot.sections);
  const withHours = shouldShowHoursInNote(state.clip, getClipBody());
  const chapters = (Array.isArray(analysis.chapters) ? analysis.chapters : []).filter(
    (item) => item && String(item.title || "").trim()
  );
  const quotes = (Array.isArray(analysis.quotes) ? analysis.quotes : []).filter(
    (item) => item && String(item?.content || "").trim()
  );
  const summarySection = summaryHtml(analysis, sections.summary, false);
  const inlineQuote = quotes.find((quote) => quote.verbatim === true);
  const owner = inlineQuote && chapters.find((chapter) =>
    chapter.summary?.trim() && chapter.from <= inlineQuote.from && inlineQuote.from < chapter.to
  );
  const remaining = owner ? quotes.filter((quote) => quote !== inlineQuote) : quotes;
  const nativeChapters = normalizeChapters(state.clip.chapters);
  const nativeChapterSource =
    !snapshot.aiChapters && nativeChapters.length > 0
      ? normalizeChapterSource(nativeChapters[0]?.source)
      : null;
  const chapterMeta = nativeChapterSource
    ? `<span class="biliscript-reading-ov-meta" data-overview-chapter-source="${nativeChapterSource}">${nativeChapterSource === "description" ? "简介时间轴" : "视频分段"}</span>`
    : "";
  const showQuotes = remaining.length > 0 || (sections.quotes && !owner);
  const quotesEmptyNote = quotes.length === 0 ? '<div class="biliscript-reading-ov-empty">没有可用的金句。</div>' : "";
  const quotesSection = showQuotes
    ? `
    <section class="biliscript-reading-ov-section" data-overview-section="quotes">
      <div class="biliscript-reading-ov-h">金句</div>
      ${quotesEmptyNote}${remaining.map((item) => quoteHtml(item, withHours)).join("")}
    </section>
  `
    : "";

  const communityItems = (Array.isArray(analysis.communitySupplement) ? analysis.communitySupplement : [])
    .map((item) => String(item || "").trim())
    .filter(Boolean);
  const communitySection =
    communityItems.length > 0
      ? `
    <section class="biliscript-reading-ov-section" data-overview-section="community-supplement">
      <div class="biliscript-reading-ov-h">社区补充</div>
      <ul class="biliscript-reading-ov-community-list">${communityItems
        .map((item) => `<li class="biliscript-reading-ov-community-item">${escapeHtml(item)}</li>`)
        .join("")}</ul>
    </section>
  `
      : "";

  const footerHtml = snapshot.phase === "ready" && hasAnyOverviewAiSection(sections)
    ? `
    <div class="biliscript-reading-ov-footer">
      <button type="button" class="biliscript-reading-ov-regen-btn" data-overview-action="refresh">
        ${READING_RESET_ICON}<span>重新生成概览</span>
      </button>
    </div>`
    : "";

  const showChapters = sections.chapters || chapters.length > 0;
  let chaptersSection = "";
  if (showChapters) {
    if (chapters.length === 0) {
      chaptersSection = `
      <section class="biliscript-reading-ov-section" data-overview-section="chapters">
        <div class="biliscript-reading-ov-h">章节</div>
        <div class="biliscript-reading-ov-empty">没有可用的章节。</div>
      </section>
    `;
    } else {
      const chapterBlocks = chapters.map((item) =>
        chapterHtml(item, withHours, false, item === owner ? inlineQuote : undefined)
      ).join("");
      const missingCount = sections.chapters ? chapters.filter((item) => item.missingSummary).length : 0;
      const missingStrip = missingCount
        ? `
    <div class="biliscript-reading-ov-strip is-partial">
      <span class="biliscript-reading-ov-strip-text">有 ${missingCount} 个章节缺少小结。</span>
      <button type="button" class="biliscript-reading-mini-btn" data-overview-action="retry">重新生成</button>
    </div>`
        : "";
      chaptersSection = `
    <section class="biliscript-reading-ov-section" data-overview-section="chapters">
      <div class="biliscript-reading-ov-h">章节${chapterMeta}</div>
      ${missingStrip}${chapterBlocks}
    </section>
  `;
    }
  }

  return `
    ${summarySection}
    ${chaptersSection}
    ${quotesSection}
    ${communitySection}
    ${footerHtml}
  `;
}

function placeholderLines(): string {
  return '<div class="biliscript-reading-ov-lines" aria-hidden="true"><span></span><span></span></div>';
}

function summaryHtml(analysis: OverviewAnalysis, enabled: boolean, loading: boolean): string {
  const summary = String(analysis.summary || "").trim();
  const native = analysis.source === "native-media";
  if (!enabled && !summary && !native) return "";
  const meta = native ? '<span class="biliscript-reading-ov-meta" data-overview-source="native-media">原生音画</span>' : "";
  const conclusion = analysis.hasConclusion && summary;
  const title = conclusion ? `${renderUiIcon("lightbulb", { size: 19 })}核心结论` : native ? "概览" : "";
  const body = summary
    ? `<p class="biliscript-reading-ov-summary">${escapeHtml(summary)}</p>`
    : !enabled ? "" : loading ? placeholderLines() : '<p class="biliscript-reading-ov-summary is-empty">简介暂未生成</p>';
  return `<section data-overview-section="summary" class="biliscript-reading-ov-section${conclusion ? " biliscript-reading-ov-conclusion" : ""}${loading ? " is-preview" : ""}">
    ${title ? `<div class="biliscript-reading-ov-h">${title}${meta}</div>` : ""}
    ${body}
  </section>`;
}

function timeHtml(from: number, withHours: boolean): string {
  const clock = formatClock(from, { hours: withHours ? "always" : "never" });
  return `<span class="biliscript-reading-time">${renderUiIcon("play", { size: 15, strokeWidth: 2.2 })}${escapeHtml(clock)}</span>`;
}

function chapterHtml(item: AnalysisChapter, withHours: boolean, loading: boolean, quote?: AnalysisQuote): string {
  const from = Number(item.from) || 0;
  const to = Number(item.to) || 0;
  const desc = String(item.summary || "").trim();
  const descHtml = desc
    ? `<div class="biliscript-reading-ov-chapter-desc">${chapterBodyHtml(desc)}</div>`
    : item.missingSummary
      ? '<div class="biliscript-reading-ov-chapter-desc is-missing">本章概括缺失</div>'
      : loading ? placeholderLines() : "";
  return `
    <article class="biliscript-reading-ov-chapter" data-seconds="${from}" data-to="${to}">
      <button type="button" class="biliscript-reading-ov-chapter-seek">
        ${timeHtml(from, withHours)}
        <span class="biliscript-reading-ov-chapter-title">${escapeHtml(item.title)}</span>
      </button>
      ${speechButton("chapter")}
      ${descHtml}
      ${quote ? quoteHtml(quote, withHours) : ""}
    </article>
  `;
}

function quoteHtml(item: AnalysisQuote, withHours: boolean): string {
  const from = Number(item.from) || 0;
  const content = escapeHtml(item.content.trim());
  return `
    <div class="biliscript-reading-ov-quote" data-seconds="${from}">
      <span class="biliscript-reading-ov-quote-text">${content}</span>
      <div class="biliscript-reading-ov-quote-foot">
        <button type="button" class="biliscript-reading-ov-quote-seek">${timeHtml(from, withHours)}</button>
        <span class="biliscript-reading-ov-quote-actions">
          <span class="biliscript-reading-ov-quote-share" role="button" tabindex="0" data-overview-action="share-quote" data-quote="${content}" aria-label="分享金句卡片" title="分享金句卡片">${READING_SHARE_ICON}</span>
          <span class="biliscript-reading-ov-quote-copy" role="button" tabindex="0" data-overview-action="copy-quote" data-quote="${content}" data-seconds="${from}" aria-label="复制该金句" title="复制该金句">${renderUiIcon("copy")}</span>
        </span>
      </div>
    </div>
  `;
}

export function onReadingOverviewKeyDown(event: KeyboardEvent): void {
  if (event.key !== "Enter" && event.key !== " ") {
    return;
  }
  const actionTarget = isElementNode(event.target)
    ? event.target.closest<HTMLElement>(
        "[data-overview-action='share-quote'], [data-overview-action='copy-quote']"
      )
    : null;
  if (!actionTarget) {
    return;
  }
  event.preventDefault();
  event.stopPropagation();
  actionTarget.click();
}

export function buildGeneratingStrip(snapshot: { stripText: string }): string {
  const text = snapshot.stripText || "正在生成概览…";
  return `
    <div class="biliscript-reading-ov-strip is-generating" role="status" aria-live="polite">
      <span class="biliscript-reading-ov-strip-text">${escapeHtml(text)}</span>
      <button type="button" class="biliscript-reading-mini-btn" data-overview-action="cancel">取消</button>
    </div>
    <div class="biliscript-reading-ov-track" aria-hidden="true"><div class="biliscript-reading-ov-fill"></div></div>
  `;
}

export function buildGeneratingPlaceholderHtml(
  directory: AnalysisChapter[],
  sections: OverviewAiSections,
  titlesOnly: boolean,
  preview: OverviewAnalysis = { summary: "", chapters: [], quotes: [] }
): string {
  const summary = summaryHtml(preview, sections.summary, true);
  const showBodies = sections.chapters && !titlesOnly;
  const chapters = directory.length ? directory : preview.chapters;
  if (chapters.length > 0) {
    const withHours = shouldShowHoursInNote(state.clip, getClipBody());
    const updates = new Map(preview.chapters.map((chapter) => [chapter.from, chapter.summary]));
    const blocks = chapters.map((chapter) => {
      const text = updates.get(chapter.from);
      return chapterHtml(text ? { ...chapter, summary: text } : chapter, withHours, showBodies);
    });
    return summary + `<section class="biliscript-reading-ov-section" data-overview-section="chapters">
      <div class="biliscript-reading-ov-h">章节</div>
      ${blocks.join("")}
    </section>`;
  }
  if (summary && !showBodies) return summary;
  return summary + `<div class="biliscript-reading-placeholder is-generating" aria-hidden="true">${placeholderLines()}</div>`;
}

export function buildCancelledStrip(): string {
  return `
    <div class="biliscript-reading-ov-strip">
      <span class="biliscript-reading-ov-strip-text">已取消概览生成。</span>
      <button type="button" class="biliscript-reading-mini-btn" data-overview-action="retry">重新生成</button>
    </div>
  `;
}

export function buildPartialStrip(snapshot: { analysis: OverviewAnalysis }): string {
  const failedCount = snapshot.analysis.failedRanges?.length || 0;
  const summaryFailed = snapshot.analysis.summaryFailed === true;
  const messages: string[] = [];
  if (failedCount) {
    messages.push(`有 ${failedCount} 个分段生成失败，对应区间的章节与金句未生成。`);
  }
  if (summaryFailed) {
    messages.push("全片简介未生成。");
  }
  return `
    <div class="biliscript-reading-ov-strip is-partial" role="status" aria-live="polite">
      <span class="biliscript-reading-ov-strip-text">${messages.join(" ")}</span>
      <button type="button" class="biliscript-reading-mini-btn" data-overview-action="retry-failed">${failedCount ? "重试失败区间" : "重试简介"}</button>
    </div>
  `;
}
