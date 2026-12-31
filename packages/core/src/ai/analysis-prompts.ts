import { normalizeSubtitleItems } from "../subtitle/signature.js";
import { formatClock } from "../shared/clock-text.js";
import type { OutlineChapter } from "../shared/chapter-outline.js";
import { normalizeSiteId, type SiteId } from "../shared/site.js";
import { DEFAULT_MAX_TOKENS } from "./output-budget.js";
import {
  renderL0LinesWithNumbers,
  serializeStateRelayCard,
  type StateRelayWindow
} from "./state-relay.js";
import type { L1ChapterNode, StateRelayCard } from "./long-video-hybrid-types.js";
import {
  ANALYSIS_SUMMARY_SYSTEM,
  CHAPTER_SUMMARY_RULE,
  COMMUNITY_DIRECTIVE_DANMAKU,
  FAST_CHAPTER_RULE,
  FAST_SUMMARY_RULE,
  INLINE_QUOTE_RULE,
  NATIVE_VIDEO_QUOTE_RULE,
  OVERVIEW_SUMMARY_RULE,
  STATE_RELAY_CARD_RULE,
  TIMESTAMP_TEACHING,
  renderAnalysisSystem,
  renderAnalysisUser,
  renderAsrCorrection,
  renderChapterOutlineRule,
  renderCommunityDirectiveBoth,
  renderCommunityDirectiveComments,
  renderGivenChaptersSystem,
  renderNativeVideoOverviewSystem,
  renderOutlineSummarySystem,
  renderStateRelayFinalSummarySystem,
  renderStateRelayGivenChaptersSystem,
  renderStateRelayOutlineSummarySystem,
  renderStateRelaySystem
} from "./prompts.generated.js";
import type { SubtitleBodyItem } from "./types.js";

interface AnalysisSiteLabels {
  videoLabel: string;
  ownerLabel: string;
  asrLead: string;
  outlineSourceLabel: string;
  outlineOriginNote: string;
}

function getAnalysisSiteLabels(site: SiteId | unknown = "bilibili"): AnalysisSiteLabels {
  if (normalizeSiteId(site) === "youtube") {
    return {
      videoLabel: "YouTube 视频",
      ownerLabel: "频道作者",
      asrLead: "YouTube 的自动字幕通常有以下特点：",
      outlineSourceLabel: "视频章节/简介",
      outlineOriginNote: "来自视频章节/简介"
    };
  }
  return {
    videoLabel: "B 站视频",
    ownerLabel: "UP 主",
    asrLead: "B 站的 AI 字幕通常有以下特点：",
    outlineSourceLabel: "视频章节/简介/评论",
    outlineOriginNote: "来自视频章节/简介/评论"
  };
}

function buildAsrCorrectionBlock(site: SiteId | unknown = "bilibili"): string {
  const { asrLead } = getAnalysisSiteLabels(site);
  return renderAsrCorrection({ asrLead });
}

interface OverviewWriting {
  summary: string;
  chapter: string;
  split: string;
}

const FAST_WRITING: OverviewWriting = {
  summary: FAST_SUMMARY_RULE,
  chapter: FAST_CHAPTER_RULE,
  split: "只在主要话题转折处分章，将相关的小话题合并"
};

const DEEP_WRITING: OverviewWriting = {
  summary: OVERVIEW_SUMMARY_RULE,
  chapter: `${CHAPTER_SUMMARY_RULE}\n${INLINE_QUOTE_RULE}`,
  split: "章节数量由你判断——在话题真正发生转折的地方分章，该多则多、该少则少"
};

function buildChapterOutlineBlock(site: SiteId | unknown = "bilibili"): string {
  const { outlineSourceLabel } = getAnalysisSiteLabels(site);
  return renderChapterOutlineRule({ outlineSourceLabel });
}

function buildAnalysisSystemPrompt(site: SiteId, writing: OverviewWriting): string {
  const { videoLabel } = getAnalysisSiteLabels(site);
  return renderAnalysisSystem({
    videoLabel,
    splitRule: writing.split,
    chapterRule: writing.chapter,
    summaryRule: writing.summary,
    asrCorrectionBlock: buildAsrCorrectionBlock(site),
    timestampTeachingBlock: TIMESTAMP_TEACHING,
    chapterOutlineBlock: buildChapterOutlineBlock(site)
  });
}

function buildGivenChaptersSystemPrompt(site: SiteId, writing: OverviewWriting): string {
  const { videoLabel } = getAnalysisSiteLabels(site);
  return renderGivenChaptersSystem({
    videoLabel,
    chapterRule: writing.chapter,
    summaryRule: writing.summary,
    asrCorrectionBlock: buildAsrCorrectionBlock(site),
    timestampTeachingBlock: TIMESTAMP_TEACHING,
    chapterOutlineBlock: buildChapterOutlineBlock(site)
  });
}

function buildOutlineSummarySystemPrompt(site: SiteId, writing: OverviewWriting): string {
  const { videoLabel } = getAnalysisSiteLabels(site);
  return renderOutlineSummarySystem({
    videoLabel,
    summaryRule: writing.summary,
    asrCorrectionBlock: buildAsrCorrectionBlock(site),
    timestampTeachingBlock: TIMESTAMP_TEACHING
  });
}

export const ANALYSIS_SYSTEM_PROMPT = buildAnalysisSystemPrompt("bilibili", FAST_WRITING);
export const GIVEN_CHAPTERS_SYSTEM_PROMPT = buildGivenChaptersSystemPrompt("bilibili", FAST_WRITING);
export const OUTLINE_SUMMARY_SYSTEM_PROMPT = buildOutlineSummarySystemPrompt("bilibili", FAST_WRITING);

export function buildOverviewCommunityDirective(
  site: SiteId | unknown = "bilibili",
  options: { includeComments?: boolean; includeDanmaku?: boolean } = { includeComments: true }
): string {
  const { ownerLabel } = getAnalysisSiteLabels(site);
  const includeComments = options.includeComments === true;
  const includeDanmaku = options.includeDanmaku === true;
  if (!includeComments && !includeDanmaku) {
    return "";
  }
  if (includeComments && includeDanmaku) {
    return renderCommunityDirectiveBoth({ ownerLabel });
  }
  if (includeDanmaku) {
    return COMMUNITY_DIRECTIVE_DANMAKU;
  }
  return renderCommunityDirectiveComments({ ownerLabel });
}

interface OverviewPromptOptions {
  site?: SiteId;
  deep?: boolean;
  hasGivenChapters?: boolean;
  titlesOnly?: boolean;
  includeComments?: boolean;
  includeDanmaku?: boolean;
}

export function getOverviewSystemPrompt({
  site = "bilibili",
  deep = false,
  hasGivenChapters = false,
  titlesOnly = false,
  includeComments = false,
  includeDanmaku = false
}: OverviewPromptOptions = {}): string {
  const writing = deep ? DEEP_WRITING : FAST_WRITING;
  const base = !hasGivenChapters
    ? buildAnalysisSystemPrompt(site, writing)
    : titlesOnly
      ? buildOutlineSummarySystemPrompt(site, writing)
      : buildGivenChaptersSystemPrompt(site, writing);
  const directive = buildOverviewCommunityDirective(site, { includeComments, includeDanmaku });
  return directive ? `${base}\n\n${directive}` : base;
}

export function getNativeVideoOverviewSystemPrompt({
  deep = false,
  hasGivenChapters = false,
  titlesOnly = false,
  includeComments = false
}: OverviewPromptOptions = {}): string {
  const chapterWriting = deep ? CHAPTER_SUMMARY_RULE : FAST_WRITING.chapter;
  const chapterGuidance = !hasGivenChapters
    ? `- 覆盖全片的章节：${deep ? "在话题真正发生转折的地方分章" : FAST_WRITING.split}，时间戳覆盖整条时间线，最后一章晚于后段门槛。
- ${chapterWriting}`
    : titlesOnly
      ? `- 不要产出章节，也不要写章节简介：用户消息里的「现成章节目录」就是最终章节划分，你只负责总体简介。`
      : `- 严格按用户消息里给出的「现成章节目录」产出章节：目录里的每个时间戳 = 一章起点，标题保持一致，不得增删或改动时间戳，只为每章补写 summary。
- ${chapterWriting}`;

  const schemaChaptersBlock =
    hasGivenChapters && titlesOnly
      ? ""
      : `  "chapters": [
    {"title": "章节标题", "timestamp": "0:00", "timestampSeconds": 0, "summary": "这一段讲了什么"}
  ],
`;

  const base = renderNativeVideoOverviewSystem({
    chapterGuidance,
    quoteBlock: deep ? `\n${NATIVE_VIDEO_QUOTE_RULE}` : "",
    summaryRule: deep ? DEEP_WRITING.summary : FAST_WRITING.summary,
    schemaChaptersBlock
  });
  const directive = includeComments ? buildOverviewCommunityDirective("youtube", { includeComments: true }) : "";
  return directive ? `${base}\n\n${directive}` : base;
}

export interface BuildNativeVideoAnalysisPromptInput {
  title?: unknown;
  ownerName?: unknown;
  videoDescription?: unknown;
  videoDuration?: unknown;
  chapterOutline?: OutlineChapter[];
  titlesOnly?: boolean;
  communityContext?: string;
}

export function buildNativeVideoAnalysisPrompt(
  input: BuildNativeVideoAnalysisPromptInput = {}
): BuiltAnalysisPrompt {
  const durationSeconds = Math.max(0, Math.floor(Number(input.videoDuration) || 0));
  const timing = {
    maxTimestampSeconds: durationSeconds,
    durationFormatted: formatClock(durationSeconds),
    lateThreshold: formatClock(Math.floor(durationSeconds * ANALYSIS_LATE_THRESHOLD_RATIO))
  };
  const hasOutline = Array.isArray(input.chapterOutline) && input.chapterOutline.length > 0;
  const durationLine =
    durationSeconds > 0
      ? `视频时长：${timing.durationFormatted}（第 ${timing.maxTimestampSeconds} 秒）——所有时间戳必须落在 0 到 ${timing.maxTimestampSeconds} 秒之间。`
      : "视频时长：以实际视频时间轴为准。";
  const lateThresholdLine = hasOutline
    ? "后段门槛：不适用——已采用现成章节目录，最后一章以目录为准。"
    : durationSeconds > 0
      ? `后段门槛：最后一个章节的时间戳必须晚于 ${timing.lateThreshold}。`
      : "后段门槛：章节须覆盖全片前、中、后段。";
  const rawDesc = String(input.videoDescription ?? "").trim();
  const clippedDesc = rawDesc ? rawDesc.slice(0, 1200) : "（无简介）";
  const chapterOutlineNote = buildChapterOutlineNote(input.chapterOutline, input.titlesOnly, "youtube");
  const communityBlock = String(input.communityContext ?? "").trim();
  const prompt = [
    `视频标题：${String(input.title ?? "").trim() || "未知"}`,
    `频道作者：${String(input.ownerName ?? "").trim() || "未知"}`,
    durationLine,
    lateThresholdLine,
    "",
    "视频简介（用于校准人名、品牌名与专业术语）：",
    clippedDesc,
    chapterOutlineNote.trim(),
    ...(communityBlock ? ["", "视频评论区参考：", communityBlock] : [])
  ]
    .filter((line, idx, list) => line !== "" || (idx > 0 && list[idx - 1] !== ""))
    .join("\n");

  return {
    prompt,
    timing,
    transcriptChars: Math.max(4000, durationSeconds * 8)
  };
}

export const ANALYSIS_SUMMARY_SYSTEM_PROMPT = ANALYSIS_SUMMARY_SYSTEM;

function renderAnalysisTranscript(items: unknown): string {
  return normalizeSubtitleItems(items)
    .map((item) => `[${formatClock(item?.from)}] ${String(item?.content ?? "").trim()}`)
    .join("\n");
}

export function tailItems(items: unknown, minChars: number): SubtitleBodyItem[] {
  const list = normalizeSubtitleItems(items);
  if (!list.length || minChars <= 0) return [];
  const tail: SubtitleBodyItem[] = [];
  let total = 0;
  for (let i = list.length - 1; i >= 0; i -= 1) {
    const item = list[i];
    if (!item) continue;
    tail.unshift(item);
    total += String(item.content ?? "").length;
    if (total >= minChars) break;
  }
  return tail;
}

const ANALYSIS_LATE_THRESHOLD_RATIO = 0.75;

function analysisTimingVariables(
  items: unknown,
  durationSeconds: unknown
): { maxTimestampSeconds: number; durationFormatted: string; lateThreshold: string } {
  const list = normalizeSubtitleItems(items);
  const last = list.length ? list[list.length - 1] : null;
  const lastStampSeconds = last ? Math.max(0, Math.floor(Number(last?.to) || Number(last?.from) || 0)) : 0;
  const effectiveSeconds = Math.max(Math.floor(Number(durationSeconds) || 0), lastStampSeconds);
  return {
    maxTimestampSeconds: effectiveSeconds,
    durationFormatted: formatClock(effectiveSeconds),
    lateThreshold: formatClock(Math.floor(effectiveSeconds * ANALYSIS_LATE_THRESHOLD_RATIO))
  };
}

export function estimateOutputTokens(
  inputChars: unknown,
  { ratio = 1, floor = 1024, ceiling = DEFAULT_MAX_TOKENS }: { ratio?: number; floor?: number; ceiling?: number } = {}
): number {
  const chars = Number.isFinite(Number(inputChars)) && Number(inputChars) > 0 ? Number(inputChars) : 0;
  const estimated = Math.ceil(chars * ratio) + 512;
  return Math.min(
    Math.ceil(Number(ceiling) || DEFAULT_MAX_TOKENS),
    Math.max(Math.ceil(Number(floor) || 1024), estimated)
  );
}

function buildChapterOutlineNote(
  outline: OutlineChapter[] | undefined,
  titlesOnly?: boolean,
  site?: SiteId
): string {
  if (!Array.isArray(outline) || outline.length === 0) {
    return "";
  }
  const { outlineOriginNote } = getAnalysisSiteLabels(site);
  const lines = outline.map(
    (item) => `${formatClock(item.seconds)} ${item.title}`
  );
  return (
    `\n现成章节目录（${outlineOriginNote}，共 ${outline.length} 章）：\n` +
    `${lines.join("\n")}\n` +
    (titlesOnly
      ? `按系统提示词的要求：这份目录就是最终章节，边界与标题原样保留；不要为章节写逐章说明，只写总体简介。`
      : `按系统提示词的要求：章节边界与标题必须完全照抄这份目录，不要增删或改动时间戳，只需为每章补写 summary。`) +
    `后段门槛不适用，最后一章以目录为准。\n`
  );
}

interface BuildAnalysisPromptInput {
  site?: SiteId;
  title?: unknown;
  ownerName?: unknown;
  videoDescription?: unknown;
  items?: unknown;
  contextItems?: unknown;
  videoDuration?: unknown;
  startSeconds?: unknown;
  segmentIndex?: unknown;
  totalSegments?: unknown;
  chapterOutline?: OutlineChapter[];
  titlesOnly?: boolean;
  communityContext?: string;
  danmakuContext?: string;
}

export interface BuiltAnalysisPrompt {
  prompt: string;
  timing: ReturnType<typeof analysisTimingVariables>;
  transcriptChars: number;
}

function buildRangeNote(
  segmentIndex: unknown,
  totalSegments: unknown,
  startSeconds: number,
  endSeconds: number
): string {
  const index = Math.floor(Number(segmentIndex) || 1);
  const total = Math.floor(Number(totalSegments) || 1);
  if (total <= 1) {
    return "";
  }
  return (
    `注意：这是长视频切分后的第 ${index} / ${total} 段，` +
    `覆盖 ${formatClock(startSeconds)} 到 ${formatClock(endSeconds)}。` +
    `只为这一段产出章节，不要涉及其它时间段。`
  );
}

function buildContextNote(contextItems: unknown): string {
  const text = renderAnalysisTranscript(contextItems);
  if (!text) {
    return "";
  }
  return `\n前情回顾（上一段的结尾，只用来理解本段承接什么，不要为它开章）：\n${text}\n`;
}

function buildAnalysisUserPrompt(input: BuildAnalysisPromptInput = {}): BuiltAnalysisPrompt {
  const items = normalizeSubtitleItems(input.items);
  const timing = analysisTimingVariables(items, input.videoDuration);
  const startSeconds = Math.max(0, Math.floor(Number(input.startSeconds) || (items.length ? Number(items[0]?.from) || 0 : 0)));
  const lastItem = items.length ? items[items.length - 1] : null;
  const endSeconds = lastItem
    ? Math.max(startSeconds, Math.floor(Number(lastItem?.to) || Number(lastItem?.from) || startSeconds))
    : startSeconds;

  const transcriptText = renderAnalysisTranscript(items);
  const { ownerLabel } = getAnalysisSiteLabels(input.site);
  const communitySections: string[] = [];
  const communityBlock = String(input.communityContext ?? "").trim();
  if (communityBlock) {
    communitySections.push(`视频评论区参考：\n${communityBlock}`);
  }
  const danmakuBlock = String(input.danmakuContext ?? "").trim();
  if (danmakuBlock) {
    communitySections.push(`视频弹幕参考：\n${danmakuBlock}`);
  }
  const communityNote = communitySections.length > 0 ? `\n${communitySections.join("\n\n")}\n` : "";
  const prompt = renderAnalysisUser({
    videoTitle: String(input.title ?? "").trim() || "未知",
    ownerLabel,
    ownerName: String(input.ownerName ?? "").trim() || "未知",
    rangeNote: buildRangeNote(input.segmentIndex, input.totalSegments, startSeconds, endSeconds),
    startFormatted: formatClock(startSeconds),
    minTimestampSeconds: String(startSeconds),
    durationFormatted: timing.durationFormatted,
    maxTimestampSeconds: String(timing.maxTimestampSeconds),
    lateThresholdLine: Array.isArray(input.chapterOutline) && input.chapterOutline.length
      ? "后段门槛：不适用——已采用现成章节目录，最后一章以目录为准。"
      : `后段门槛：最后一个章节的时间戳必须晚于 ${timing.lateThreshold}。`,
    videoDescription: String(input.videoDescription ?? "").trim() || "（无简介）",
    chapterOutlineNote: buildChapterOutlineNote(input.chapterOutline, input.titlesOnly, input.site),
    communityNote,
    contextNote: buildContextNote(input.contextItems),
    transcriptText
  });
  return { prompt, timing, transcriptChars: transcriptText.length };
}

export function buildAnalysisPrompt(input: BuildAnalysisPromptInput = {}): BuiltAnalysisPrompt {
  return buildAnalysisUserPrompt(input);
}

export function buildAnalysisSummaryPrompt(
  parts: unknown,
  { title, maxTimestampSeconds }: { title?: unknown; maxTimestampSeconds?: unknown } = {}
): BuiltAnalysisPrompt {
  const sections = (Array.isArray(parts) ? parts : []).map((rawPart, index) => {
    const part = rawPart && typeof rawPart === "object" ? rawPart as {
      summary?: unknown;
      chapters?: Array<{ from?: unknown; title?: unknown; summary?: unknown }>;
    } : {};
    const summary = String(part.summary ?? "").trim();
    const chapters = (Array.isArray(part.chapters) ? part.chapters : [])
      .map((chapter) => {
        const chapterTitle = String(chapter?.title ?? "").trim();
        if (!chapterTitle) return "";
        const chapterSummary = String(chapter?.summary ?? "").trim();
        return `- ${formatClock(Number(chapter?.from) || 0)} ${chapterTitle}${chapterSummary ? `：${chapterSummary}` : ""}`;
      })
      .filter(Boolean)
      .join("\n");
    return [`第 ${index + 1} 段`, summary, chapters].filter(Boolean).join("\n");
  }).filter((section) => section.includes("\n"));
  const prompt = `视频标题：${String(title ?? "").trim() || "未知"}\n\n各段内容概述与章节：\n${sections.join("\n\n")}`;
  return {
    prompt,
    timing: analysisTimingVariables([], maxTimestampSeconds),
    transcriptChars: prompt.length
  };
}

function buildStateRelaySystemPrompt(site: SiteId, split: string, chapter: string): string {
  const { videoLabel } = getAnalysisSiteLabels(site);
  return renderStateRelaySystem({
    videoLabel,
    splitRule: split,
    chapterRule: chapter,
    asrCorrectionBlock: buildAsrCorrectionBlock(site),
    stateRelayCardBlock: STATE_RELAY_CARD_RULE
  });
}

function buildStateRelayGivenChaptersSystemPrompt(site: SiteId, writing: OverviewWriting): string {
  const { videoLabel } = getAnalysisSiteLabels(site);
  return renderStateRelayGivenChaptersSystem({
    videoLabel,
    chapterRule: writing.chapter,
    asrCorrectionBlock: buildAsrCorrectionBlock(site),
    stateRelayCardBlock: STATE_RELAY_CARD_RULE
  });
}

function buildStateRelayOutlineSummarySystemPrompt(site: SiteId | unknown = "bilibili"): string {
  const { videoLabel } = getAnalysisSiteLabels(site);
  return renderStateRelayOutlineSummarySystem({
    videoLabel,
    asrCorrectionBlock: buildAsrCorrectionBlock(site),
    stateRelayCardBlock: STATE_RELAY_CARD_RULE
  });
}

export const STATE_RELAY_SYSTEM_PROMPT = getStateRelaySystemPrompt();
export const STATE_RELAY_GIVEN_CHAPTERS_SYSTEM_PROMPT = buildStateRelayGivenChaptersSystemPrompt("bilibili", FAST_WRITING);
export const STATE_RELAY_OUTLINE_SUMMARY_SYSTEM_PROMPT = buildStateRelayOutlineSummarySystemPrompt("bilibili");

export function getStateRelaySystemPrompt({
  site = "bilibili",
  deep = false,
  hasGivenChapters = false,
  titlesOnly = false
}: OverviewPromptOptions = {}): string {
  const writing = deep ? DEEP_WRITING : FAST_WRITING;
  if (!hasGivenChapters) {
    return buildStateRelaySystemPrompt(site, deep ? "在话题真正转折处分章" : writing.split, writing.chapter);
  }
  return titlesOnly
    ? buildStateRelayOutlineSummarySystemPrompt(site)
    : buildStateRelayGivenChaptersSystemPrompt(site, writing);
}

function buildStateRelayFinalSummarySystemPrompt(writing: OverviewWriting): string {
  return renderStateRelayFinalSummarySystem({ summaryRule: writing.summary });
}

export const STATE_RELAY_FINAL_SUMMARY_SYSTEM_PROMPT = buildStateRelayFinalSummarySystemPrompt(FAST_WRITING);

export function getStateRelayFinalSummarySystemPrompt({
  site = "bilibili",
  deep = false,
  includeComments = false,
  includeDanmaku = false
}: OverviewPromptOptions = {}): string {
  const directive = buildOverviewCommunityDirective(site, { includeComments, includeDanmaku });
  const summary = deep ? buildStateRelayFinalSummarySystemPrompt(DEEP_WRITING) : STATE_RELAY_FINAL_SUMMARY_SYSTEM_PROMPT;
  const prompt = `仅依据全片章节目录与主线状态卡写全片总结。\n${summary}`;
  return directive ? `${prompt}\n\n${directive}` : prompt;
}

export interface BuildStateRelayStepPromptInput {
  site?: SiteId;
  title?: unknown;
  ownerName?: unknown;
  videoDescription?: unknown;
  window: StateRelayWindow;
  totalWindows: number;
  previousStateCard: StateRelayCard | null;
  chapterOutline?: OutlineChapter[];
  titlesOnly?: boolean;
}

export function buildStateRelayStepPrompt(input: BuildStateRelayStepPromptInput): BuiltAnalysisPrompt {
  const { window, totalWindows } = input;
  const { ownerLabel } = getAnalysisSiteLabels(input.site);
  const transcriptText = renderL0LinesWithNumbers(window.lines);
  const overlapText = renderL0LinesWithNumbers(window.overlapLines);
  const stateCardText = serializeStateRelayCard(input.previousStateCard);
  const outlineNote = buildChapterOutlineNote(input.chapterOutline, input.titlesOnly, input.site);

  const sections: string[] = [
    `视频标题：${String(input.title ?? "").trim() || "未知"}`,
    `${ownerLabel}：${String(input.ownerName ?? "").trim() || "未知"}`,
    `注意：这是长视频滑动状态接力扫描的第 ${window.windowIndex + 1} / ${totalWindows} 段，覆盖 ${formatClock(window.fromSeconds)}（第 ${window.fromSeconds} 秒，行 #${window.startLineNumber}）到 ${formatClock(window.toSeconds)}（第 ${window.toSeconds} 秒，行 #${window.endLineNumber}）。只为本窗口字幕开章。`,
    `视频简介（用于校正人名、品牌名与术语写法）：\n${String(input.videoDescription ?? "").trim() || "（无简介）"}`
  ];

  if (outlineNote) {
    sections.push(outlineNote.trim());
  }
  if (stateCardText) {
    sections.push(stateCardText);
  }
  if (overlapText) {
    sections.push(`前情只读字幕（仅供理解承接，禁止开章或引用）：\n${overlapText}`);
  }
  sections.push(`本段字幕（格式 #行号 [时间戳] 原文）：\n${transcriptText}`);

  const prompt = sections.join("\n\n");
  return {
    prompt,
    timing: analysisTimingVariables(window.lines, window.toSeconds),
    transcriptChars: transcriptText.length
  };
}

export function buildStateRelayFinalSummaryPrompt({
  title,
  videoDuration,
  chapters,
  finalStateCard,
  communityContext,
  danmakuContext
}: {
  title?: unknown;
  videoDuration?: unknown;
  chapters: readonly L1ChapterNode[];
  finalStateCard: StateRelayCard | null;
  communityContext?: string;
  danmakuContext?: string;
}): BuiltAnalysisPrompt {
  const lines = (Array.isArray(chapters) ? chapters : []).map((ch) => {
    const range = `[${formatClock(ch.from)}-${formatClock(ch.to)}]`;
    const thesis = ch.coreThesis ? `：${ch.coreThesis}` : "";
    const entities = ch.keyEntities.length > 0 ? `（关键术语：${ch.keyEntities.slice(0, 4).join("/")}）` : "";
    return `- ${range} ${ch.title}${thesis}${entities}`;
  });

  const parts: string[] = [`视频标题：${String(title ?? "").trim() || "未知"}`];
  if (finalStateCard) {
    const stateLines: string[] = [];
    if (finalStateCard.rollingSummary) {
      stateLines.push(`主线论点：${finalStateCard.rollingSummary}`);
    }
    if (finalStateCard.confirmedEntities.length > 0) {
      stateLines.push(`统一术语：${finalStateCard.confirmedEntities.join(" / ")}`);
    }
    if (finalStateCard.openThreads.length > 0) {
      stateLines.push(`延续线索：${finalStateCard.openThreads.join("；")}`);
    }
    if (stateLines.length > 0) {
      parts.push(`最终状态卡摘要：\n${stateLines.join("\n")}`);
    }
  }
  parts.push(`全片 L1 章节目录：\n${lines.join("\n") || "（无章节节点）"}`);
  const communityBlock = String(communityContext ?? "").trim();
  if (communityBlock) {
    parts.push(`视频评论区参考：\n${communityBlock}`);
  }
  const danmakuBlock = String(danmakuContext ?? "").trim();
  if (danmakuBlock) {
    parts.push(`视频弹幕参考：\n${danmakuBlock}`);
  }

  const prompt = parts.join("\n\n");
  return {
    prompt,
    timing: analysisTimingVariables([], videoDuration),
    transcriptChars: prompt.length
  };
}
