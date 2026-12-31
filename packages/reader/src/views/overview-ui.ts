import type { AnalysisChapter, OverviewAnalysis } from "@biliscript/core/ai/analysis-validate";
import type { BiliOfficialSummary } from "@biliscript/core/bilibili/official-summary";
import { shouldShowHoursInNote } from "@biliscript/core/notes/section-lines";
import { formatClock } from "@biliscript/core/shared/clock-text";
import { hasAnyOverviewAiSection, normalizeOverviewAiSections, type OverviewAiSections } from "@biliscript/core/shared/overview-sections";
import { escapeHtml } from "@biliscript/core/shared/string-utils";
import { normalizeChapterSource, type ChapterSource, type DanmakuDigest } from "@biliscript/core/shared/video-dto";
import { normalizeChapters } from "@biliscript/core/subtitle/chapters";
import { state } from "../state/page-state.js";
import { renderUiIcon } from "../ui/icon-registry.js";
import { speechButton } from "../ui/speech-button.js";
import { chapterBodyHtml } from "./overview-article.js";
import { READING_RESET_ICON } from "../ui/reading-icons.js";

export function getClipBody(): { from: number; to: number; content: string }[] {
  return Array.isArray(state.clip.subtitleBody) ? state.clip.subtitleBody : [];
}

function overviewMaxSeconds(): number {
  const body = getClipBody();
  const last = body[body.length - 1];
  const duration = Number(state.clip.videoDuration) || 0;
  const lastTo = last ? Number(last.to ?? last.from) || 0 : 0;
  return Math.max(duration, lastTo, 0);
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

export function buildChapterSkeletonSectionHtml(skeleton: ZeroTokenChapterSkeleton, digest?: DanmakuDigest): string {
  return `
    <section class="biliscript-reading-ov-section biliscript-reading-ov-skeleton" data-overview-section="chapters" data-chapter-skeleton="1" data-chapter-source="${skeleton.source}">
      <div class="biliscript-reading-ov-h">${escapeHtml(skeleton.heading)}</div>
      ${chaptersHtml(skeleton.chapters, false, digest)}
    </section>
  `;
}

export function buildOfficialSummaryHtml(official: BiliOfficialSummary, sections: OverviewAiSections, digest?: DanmakuDigest): string {
  const summary = sections.summary ? official.summary : "";
  const chapters = sections.chapters ? official.chapters : [];
  if (!summary && !chapters.length) return "";
  return `
    <section class="biliscript-reading-ov-section" data-overview-section="bili-official">
      <div class="biliscript-reading-ov-h">B 站官方 AI 总结</div>
      ${summary ? `<p class="biliscript-reading-ov-summary">${escapeHtml(summary)}</p>` : ""}
      ${chaptersHtml(chapters, false, digest)}
    </section>
  `;
}

interface OverviewResultSnapshot {
  readonly phase: "ready" | "generating" | "partial" | "cancelled" | "error";
  readonly analysis: OverviewAnalysis;
  readonly sections?: OverviewAiSections;
  readonly chapterDanmaku?: DanmakuDigest;
  readonly aiChapters: boolean;
}

export function buildResultSectionsHtml(snapshot: OverviewResultSnapshot): string {
  const analysis = snapshot.analysis;

  const sections = normalizeOverviewAiSections(snapshot.sections);
  const chapters = (Array.isArray(analysis.chapters) ? analysis.chapters : []).filter(
    (item) => item && String(item.title || "").trim()
  );
  const summarySection = summaryHtml(analysis, sections.summary, false);
  const nativeChapters = normalizeChapters(state.clip.chapters);
  const nativeChapterSource =
    !snapshot.aiChapters && nativeChapters.length > 0
      ? normalizeChapterSource(nativeChapters[0]?.source)
      : null;
  const chapterMeta = nativeChapterSource
    ? `<span class="biliscript-reading-ov-meta" data-overview-chapter-source="${nativeChapterSource}">${nativeChapterSource === "description" ? "简介时间轴" : "视频分段"}</span>`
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
      ${speechButton("overview", "biliscript-reading-ov-speech-btn")}
      <div class="biliscript-reading-ov-footer-actions">
        <button type="button" class="biliscript-reading-ov-regen-btn" data-overview-action="deep">
          ${renderUiIcon("lightbulb", { size: 16 })}<span>深入总结一次</span>
        </button>
        <button type="button" class="biliscript-reading-ov-regen-btn" data-overview-action="refresh">
          ${READING_RESET_ICON}<span>重新生成概览</span>
        </button>
      </div>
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
      const chapterBlocks = chaptersHtml(chapters, false, snapshot.chapterDanmaku);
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

function hotspotsHtml(digest: DanmakuDigest, from: number, until: number, withHours: boolean): string {
  const peaks = digest.hotspots?.filter(peak => peak.startSec >= from && peak.startSec < until);
  if (!peaks?.length) return "";
  const sampled = digest.sampledSegments < digest.totalSegments
    ? ` · 已采样 ${digest.sampledSegments}/${digest.totalSegments} 段`
    : "";
  const buttons = peaks.map(({ startSec, endSec, count, examples, repetitive }) => {
    const id = `biliscript-ov-peak-${startSec}`;
    const range = [startSec, endSec].map(time => formatClock(time, { hours: withHours ? "always" : "never" })).join("–");
    const lines = examples.map(({ content }) => `<span>${escapeHtml(content)}</span>`).join("") || "<span>暂无可预览的弹幕</span>";
    return `<button type="button" class="biliscript-reading-ov-hotspot" data-seconds="${startSec}"
        aria-label="跳转到弹幕热点 ${range}，${count} 条弹幕" aria-describedby="${id}">
        ${timeHtml(startSec, withHours)}<span>${count} 条</span>
      </button>
      <span role="tooltip" id="${id}" class="biliscript-reading-ov-hotspot-preview">
        <span>${range}${repetitive ? " · 重复或集中发送较多" : ""}</span>${lines}
      </span>`;
  });
  return `<div class="biliscript-reading-ov-hotspots"><span>弹幕热点${sampled}</span>${buttons.join("")}</div>`;
}

function chaptersHtml(chapters: AnalysisChapter[], loading: boolean, digest?: DanmakuDigest): string {
  const withHours = shouldShowHoursInNote(state.clip, getClipBody());
  const maxSeconds = overviewMaxSeconds();
  return chapters.map((item, index) => {
    const end = Math.min(item.to > item.from ? item.to : Infinity, chapters[index + 1]?.from ?? Infinity);
    const hotspots = digest ? hotspotsHtml(digest, item.from, end, withHours) : "";
    return chapterHtml(item, withHours, loading, maxSeconds, hotspots);
  }).join("");
}

function chapterHtml(item: AnalysisChapter, withHours: boolean, loading: boolean, maxSeconds: number, hotspots: string): string {
  const from = Number(item.from) || 0;
  const to = Number(item.to) || 0;
  const desc = String(item.summary || "").trim();
  const descHtml = desc
    ? `<div class="biliscript-reading-ov-chapter-desc">${chapterBodyHtml(desc, { withHours, maxSeconds })}</div>`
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
      ${hotspots}
    </article>
  `;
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
  preview: OverviewAnalysis = { summary: "", chapters: [] },
  digest?: DanmakuDigest
): string {
  const summary = summaryHtml(preview, sections.summary, true);
  const showBodies = sections.chapters && !titlesOnly;
  const chapters = directory.length ? directory : preview.chapters;
  if (chapters.length > 0) {
    const updates = new Map(preview.chapters.map((chapter) => [chapter.from, chapter.summary]));
    const updated = chapters.map((chapter) => {
      const text = updates.get(chapter.from);
      return text ? { ...chapter, summary: text } : chapter;
    });
    return summary + `<section class="biliscript-reading-ov-section" data-overview-section="chapters">
      <div class="biliscript-reading-ov-h">章节</div>
      ${chaptersHtml(updated, showBodies, digest)}
    </section>`;
  }
  if (summary && !showBodies) return summary;
  return summary + `<div class="biliscript-reading-placeholder is-generating" aria-hidden="true">${placeholderLines()}</div>`;
}

export function buildCancelledStrip(snapshot?: { errorText?: string }): string {
  const reason = String(snapshot?.errorText ?? "").trim() || "已取消概览生成。";
  return `
    <div class="biliscript-reading-ov-strip">
      <span class="biliscript-reading-ov-strip-text">${escapeHtml(reason)}</span>
      <button type="button" class="biliscript-reading-mini-btn" data-overview-action="retry">重新生成</button>
    </div>
  `;
}

export function buildPartialStrip(snapshot: { analysis: OverviewAnalysis }): string {
  const failedCount = snapshot.analysis.failedRanges?.length || 0;
  const summaryFailed = snapshot.analysis.summaryFailed === true;
  const messages: string[] = [];
  if (failedCount) {
    messages.push(`有 ${failedCount} 个分段生成失败，对应区间的章节未生成。`);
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
