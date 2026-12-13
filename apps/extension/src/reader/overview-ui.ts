import { state } from "@biliscript/reader/core/state";
import { activeById, getActiveReaderWindow } from "@biliscript/reader/shared/active-host";
import {
  isElementNode,
  isHtmlButton,
  prefersActiveReducedMotion,
  requireActiveById,
  resolveNodeDocument,
  resolveNodeWindow,
  writeActiveClipboardText,
} from "@biliscript/reader/shared/cross-doc";
import { escapeHtml } from "@biliscript/core/shared/string-utils";

import {
  canOfferManualAsrReason,
  getAsrFailureNotice,
  requiresAsrSetup
} from "@biliscript/core/settings/asr-failure-notice";
import { classifyOverviewSetupError, type OverviewSetupErrorClass } from "@biliscript/core/settings/overview-setup-error";
import { formatClock } from "@biliscript/core/shared/clock-text";
import { getSiteCapabilities } from "@biliscript/reader/shared/site";
import { normalizeChapterSource, type ChapterSource } from "@biliscript/core/shared/video-dto";
import { normalizeChapters } from "@biliscript/core/subtitle/chapters";
import {
  hasAnyOverviewAiSection,
  normalizeOverviewAiSections
} from "@biliscript/core/shared/overview-sections";
import { dispatchNoteExport } from "../notes/export-actions.js";
import { shouldShowHoursInNote } from "@biliscript/core/notes/section-lines";
import { getNoteExportActionVisual, syncNoteExportIconButton } from "@biliscript/reader/ui/note-export-visual";
import { renderUiIcon } from "@biliscript/reader/ui/icon-registry";
import { READING_COPY_ICON, READING_PLAY_ICON, READING_RESET_ICON, READING_SHARE_ICON } from "@biliscript/reader/ui/reading-icons";
import { flashCopyFailure, flashCopySuccess } from "@biliscript/reader/ui/copy-feedback";
import { collapseBanner } from "@biliscript/reader/ui/banner-motion";
import { bindScrollTopRecede, syncScrollTopRecedeState } from "@biliscript/reader/ui/spring-motion";
import { ids } from "@biliscript/reader/reader/state";
import { isReaderTranscribing } from "./transcribe-banner.js";
import { jumpReadingTarget, syncReadingOverviewActiveChapter } from "./sync.js";
import { withReader } from "../ui/reader-gate.js";
import { openQuoteShareModal } from "./quote-share-modal.js";
import { requestReaderManualAsr } from "./manual-asr-trigger.js";
import type { AnalysisChapter, AnalysisQuote, OverviewAnalysis } from "../ai/analysis.js";
import {
  NATIVE_VIDEO_ACTIVE_NOTICE,
  syncNativeVideoToggleBar,
  type NativeVideoStateSnapshot
} from "./native-video-state.js";
import type { ReaderOverviewSnapshot } from "./overview-coordinator.js";

export interface OverviewUiActions {
  generate?: () => void;
  retry: () => void;
  grantPermission?: () => void;
  retryWithSubtitle?: () => void;
  cancel: () => void;
  setup: (errorClass: OverviewSetupErrorClass) => void;
  openTranscribeSettings: () => void;
  openOverviewSettings?: () => void;
  toggleNativeVideo?: () => void;
}

let registeredActions: OverviewUiActions | null = null;
let hadSelectionOnOverviewPointerDown = false;

export function registerOverviewUiActions(actions: OverviewUiActions): void {
  registeredActions = actions;
}

export function markOverviewPointerDownSelection(
  hasSelection = Boolean(getActiveReaderWindow().getSelection()?.toString().trim())
): void {
  hadSelectionOnOverviewPointerDown = hasSelection;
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

export function buildOverviewExportButtonHtml(): string {
  const visual = getNoteExportActionVisual(state.settings?.noteExportTarget);
  return `<button id="${ids.readingOverviewExportBtn}" type="button" class="biliscript-reading-icon-btn" data-overview-action="export-note" data-note-target="${visual.target}" title="${visual.label}" aria-label="${visual.label}" hidden>${visual.icon}</button>`;
}

export function syncOverviewExportButton(options: { visible?: boolean; target?: unknown } = {}): void {
  const button = activeById(ids.readingOverviewExportBtn, "button");
  if (!button) {
    return;
  }
  if (typeof options.visible === "boolean") {
    button.hidden = !options.visible;
  }
  syncNoteExportIconButton(button, options.target ?? state.settings?.noteExportTarget);
}

function buildOverviewNativeVideoBarContentHtml(): string {
  return `
                <div class="biliscript-reading-ov-toolbar-inner">
                  <button id="${ids.readingOverviewNativeVideoToggle}" type="button" class="biliscript-reading-ov-native-toggle" data-overview-action="toggle-native-video" aria-pressed="false">
                    <span class="biliscript-reading-ov-native-toggle-icon" aria-hidden="true">${renderUiIcon("play", { size: 14 })}</span>
                    <span class="biliscript-reading-ov-native-toggle-label">原生看片</span>
                  </button>
                  <span id="${ids.readingOverviewNativeVideoReason}" class="biliscript-reading-ov-native-reason" hidden></span>
                </div>
  `;
}

export function syncOverviewNativeVideoBar(nativeVideo?: NativeVideoStateSnapshot): void {
  const bar = activeById(ids.readingOverviewNativeVideoBar);
  if (!bar) {
    return;
  }
  const eligibility = nativeVideo?.eligibility;
  if (!eligibility || !eligibility.visible) {
    collapseBanner(bar, {
      onCollapsed: () => {
        bar.innerHTML = "";
      }
    });
    return;
  }

  let toggle = bar.querySelector<HTMLButtonElement>(`#${ids.readingOverviewNativeVideoToggle}`);
  let reason = bar.querySelector<HTMLElement>(`#${ids.readingOverviewNativeVideoReason}`);
  if (!toggle || !reason) {
    bar.innerHTML = buildOverviewNativeVideoBarContentHtml();
    toggle = bar.querySelector<HTMLButtonElement>(`#${ids.readingOverviewNativeVideoToggle}`);
    reason = bar.querySelector<HTMLElement>(`#${ids.readingOverviewNativeVideoReason}`);
  }
  syncNativeVideoToggleBar({ bar, toggle, reason }, nativeVideo, "overview");
}

export function buildOverviewTabBodyHtml(): string {
  return `
              <div id="${ids.readingOverviewNativeVideoBar}" class="biliscript-reading-ov-toolbar" hidden></div>
              <div id="${ids.readingOverviewBody}" class="biliscript-reading-overview">
                <div class="biliscript-reading-placeholder biliscript-reading-ov-empty-card">
                  <div class="biliscript-reading-placeholder-title">概览还未生成</div>
                </div>
              </div>
  `;
}

export function bindReadingOverviewEvents(): void {
  const readingOverviewBody = requireActiveById(ids.readingOverviewBody);
  bindScrollTopRecede(readingOverviewBody);
  readingOverviewBody.addEventListener("pointerdown", () => {
    markOverviewPointerDownSelection();
  });
  readingOverviewBody.addEventListener("keydown", (event) => {
    onReadingOverviewKeyDown(event);
  });
  readingOverviewBody.addEventListener("click", (event) => {
    if (registeredActions) {
      onReadingOverviewClick(event);
      return;
    }
    withReader("overview click", (reader) => reader.onReadingOverviewClick(event));
  });
  const exportBtn = activeById(ids.readingOverviewExportBtn, "button");
  exportBtn?.addEventListener("click", (event) => {
    withReader("overview export click", (reader) => reader.onReadingOverviewClick(event));
  });
  const nativeVideoBar = activeById(ids.readingOverviewNativeVideoBar);
  nativeVideoBar?.addEventListener("click", (event) => {
    const target = event.target instanceof Element
      ? event.target.closest('[data-overview-action="toggle-native-video"]')
      : null;
    if (!target) {
      return;
    }
    withReader("overview native video toggle", (reader) => reader.onReadingOverviewClick(event));
  });
}

function getClipBody(): { from: number; to: number; content: string }[] {
  return Array.isArray(state.clip.subtitleBody) ? state.clip.subtitleBody : [];
}

export function updateGeneratingStripText(text: string): boolean {
  const node = activeById(ids.readingOverviewBody)?.querySelector(
    ".biliscript-reading-ov-strip.is-generating .biliscript-reading-ov-strip-text"
  );
  if (node) {
    const nextText = text || "正在生成概览…";
    if (node.textContent !== nextText) {
      node.textContent = nextText;
    }
    return true;
  }
  return false;
}

const lastOverviewPhaseByBody = new WeakMap<HTMLElement, string>();

export function renderReadingOverview(snapshot: ReaderOverviewSnapshot): void {
  const sections = normalizeOverviewAiSections(snapshot.sections);
  const hasAnyAi = hasAnyOverviewAiSection(sections);
  syncOverviewNativeVideoBar(hasAnyAi ? snapshot.nativeVideo : undefined);
  const body = activeById(ids.readingOverviewBody);
  if (!body) {
    return;
  }
  const prevPhase = lastOverviewPhaseByBody.get(body);
  lastOverviewPhaseByBody.set(body, snapshot.phase);
  body.innerHTML = buildOverviewBodyHtml(snapshot);
  bindScrollTopRecede(body);
  syncScrollTopRecedeState(body);
  if (
    prevPhase &&
    prevPhase !== snapshot.phase &&
    (snapshot.phase === "ready" || snapshot.phase === "partial") &&
    !prefersActiveReducedMotion(body)
  ) {
    const target = body.querySelector<HTMLElement>(".biliscript-reading-ov-sections") ?? body;
    if (typeof target.animate === "function") {
      try {
        target.animate(
          [
            { opacity: 0, transform: "translateY(6px)" },
            { opacity: 1, transform: "translateY(0)" }
          ],
          { duration: 160, easing: "cubic-bezier(0.32, 0.72, 0, 1)" }
        );
      } catch {}
    }
  }
  syncOverviewExportButton({
    visible: snapshot.phase === "ready" || snapshot.phase === "partial"
  });
  syncReadingOverviewActiveChapter();
}

function buildNativeVideoActiveNoticeHtml(snapshot: ReaderOverviewSnapshot): string {
  const native = snapshot.nativeVideo;
  if (!native?.enabled || !native.eligibility.visible || !native.eligibility.eligible) {
    return "";
  }
  return `<div class="biliscript-reading-ov-strip is-native-video" role="note"><span class="biliscript-reading-ov-strip-text">${NATIVE_VIDEO_ACTIVE_NOTICE}</span></div>`;
}

function buildOverviewBodyHtml(snapshot: ReaderOverviewSnapshot): string {
  const sections = normalizeOverviewAiSections(snapshot.sections);
  const hasAnyAi = hasAnyOverviewAiSection(sections);
  const nativeNoticeStrip = hasAnyAi ? buildNativeVideoActiveNoticeHtml(snapshot) : "";
  const hotNotice = getSiteCapabilities(state.clip.site).supportsHotComments
    ? String(state.clip.hotCommentsNotice || "").trim()
    : "";
  const danmakuNotice = getSiteCapabilities(state.clip.site).supportsDanmaku
    ? String(state.clip.danmakuNotice || "").trim()
    : "";
  const communityNoticeStrips = hasAnyAi
    ? [hotNotice, danmakuNotice]
        .filter(Boolean)
        .map(
          (notice) =>
            `<div class="biliscript-reading-ov-strip"><span class="biliscript-reading-ov-strip-text">${escapeHtml(notice)}</span></div>`
        )
        .join("")
    : "";
  const skeleton = resolveZeroTokenChapterSkeleton();
  const skeletonHtml = skeleton ? buildChapterSkeletonSectionHtml(skeleton) : "";
  switch (snapshot.phase) {
    case "empty":
      if (!hasAnyAi) {
        return buildAllAiDisabledStripHtml() + (skeletonHtml || buildEmptyStateHtml(snapshot));
      }
      return nativeNoticeStrip + buildEmptyStateHtml(snapshot) + skeletonHtml;
    case "generating":
      return (
        nativeNoticeStrip +
        buildGeneratingStrip(snapshot) +
        (snapshot.analysis
          ? buildResultSectionsHtml({ ...snapshot, analysis: snapshot.analysis })
          : skeletonHtml || buildGeneratingPlaceholderHtml())
      );
    case "partial":
      return nativeNoticeStrip + communityNoticeStrips + buildPartialStrip(snapshot) + buildResultSectionsHtml(snapshot);
    case "error":
      return nativeNoticeStrip + buildErrorStrip(snapshot) + (snapshot.analysis ? "" : skeletonHtml);
    case "cancelled":
      return nativeNoticeStrip + buildCancelledStrip() + (snapshot.analysis ? "" : skeletonHtml);
    case "ready":
      return nativeNoticeStrip + communityNoticeStrips + buildResultSectionsHtml(snapshot);
    case "idle":
      return nativeNoticeStrip + communityNoticeStrips + buildIdleStateHtml(snapshot, skeleton);
    default: {
      const _exhaustive: never = snapshot;
      return _exhaustive;
    }
  }
}

interface ZeroTokenChapterSkeleton {
  chapters: AnalysisChapter[];
  source: ChapterSource;
  heading: string;
}

function resolveZeroTokenChapterSkeleton(): ZeroTokenChapterSkeleton | null {
  const sharedChapters = normalizeChapters(state.clip.chapters);
  if (sharedChapters.length === 0) {
    return null;
  }

  const body = getClipBody();
  const durationNum = Math.floor(Number(state.clip.videoDuration) || 0);
  const lastBodyTo =
    body.length > 0
      ? Math.floor(Number(body[body.length - 1]?.to ?? body[body.length - 1]?.from) || 0)
      : 0;
  const endSeconds = Math.max(durationNum, lastBodyTo, 0);

  const source = normalizeChapterSource(sharedChapters[0]?.source);
  const chapters: AnalysisChapter[] = sharedChapters.map((item, idx) => {
    const from = Math.max(0, Math.floor(Number(item.from) || 0));
    const next = sharedChapters[idx + 1];
    const nextFrom = next ? Math.max(0, Math.floor(Number(next.from) || 0)) : null;
    const explicitTo = Math.floor(Number(item.to) || 0);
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

function buildChapterSkeletonSectionHtml(skeleton: ZeroTokenChapterSkeleton): string {
  const withHours = shouldShowHoursInNote(state.clip, getClipBody());
  const chapterBlocks = skeleton.chapters.map((item) => chapterCardHtml(item, withHours)).join("");
  return `
    <section class="biliscript-reading-ov-section biliscript-reading-ov-skeleton" data-chapter-skeleton="1" data-chapter-source="${skeleton.source}">
      <div class="biliscript-reading-ov-h">${escapeHtml(skeleton.heading)}</div>
      ${chapterBlocks}
    </section>
  `;
}

function buildAllAiDisabledStripHtml(): string {
  return `
    <div class="biliscript-reading-ov-strip" role="status" aria-live="polite">
      <span class="biliscript-reading-ov-strip-text">已关闭全部 AI 概览内容</span>
      <button type="button" class="biliscript-reading-mini-btn is-primary" data-overview-action="open-overview-settings">前往设置</button>
    </div>
  `;
}

function buildIdleStateHtml(
  snapshot: Extract<ReaderOverviewSnapshot, { phase: "idle" }>,
  skeleton: ZeroTokenChapterSkeleton | null
): string {
  const sections = normalizeOverviewAiSections(snapshot.sections);
  const hasAnyAi = hasAnyOverviewAiSection(sections);

  if (!hasAnyAi) {
    if (skeleton) {
      return `${buildAllAiDisabledStripHtml()}${buildChapterSkeletonSectionHtml(skeleton)}`;
    }
    return `
      <div class="biliscript-reading-placeholder biliscript-reading-ov-empty-card">
        <div class="biliscript-reading-placeholder-title">已关闭全部 AI 概览内容</div>
        <div class="biliscript-reading-empty-actions">
          <button type="button" class="biliscript-reading-mini-btn is-primary" data-overview-action="open-overview-settings">前往设置</button>
        </div>
      </div>
    `;
  }

  if (skeleton) {
    return `
      <div class="biliscript-reading-ov-strip">
        <span class="biliscript-reading-ov-strip-text">AI 概览未生成</span>
        <button type="button" class="biliscript-reading-mini-btn is-primary" data-overview-action="generate">生成 AI 概览</button>
      </div>
      ${buildChapterSkeletonSectionHtml(skeleton)}
    `;
  }

  return `
    <div class="biliscript-reading-placeholder biliscript-reading-ov-empty-card">
      <div class="biliscript-reading-placeholder-title">概览还未生成</div>
      <div class="biliscript-reading-empty-actions">
        <button type="button" class="biliscript-reading-mini-btn is-primary" data-overview-action="generate">生成概览</button>
      </div>
    </div>
  `;
}

function buildEmptyStateHtml(snapshot: Extract<ReaderOverviewSnapshot, { phase: "empty" }>): string {
  const autoGenerate = snapshot.autoGenerate !== false;
  const fetchState = snapshot.subtitleFetchState ?? state.clip.subtitleFetchState;
  const noSubtitleReason =
    snapshot.noSubtitleReason !== undefined ? snapshot.noSubtitleReason : state.clip.noSubtitleReason;
  if (isReaderTranscribing()) {
    return `
      <div class="biliscript-reading-placeholder biliscript-reading-ov-empty-card">
        <div class="biliscript-reading-placeholder-title">${autoGenerate ? "概览等字幕就绪后自动生成" : "字幕转写中，就绪后可手动生成概览"}</div>
      </div>
    `;
  }
  if (fetchState === "loading") {
    return `
      <div class="biliscript-reading-placeholder biliscript-reading-ov-empty-card">
        <div class="biliscript-reading-placeholder-title">${autoGenerate ? "字幕抓取中，就绪后自动生成概览" : "字幕抓取中，就绪后可手动生成概览"}</div>
      </div>
    `;
  }
  let title = "该视频没有可用字幕";
  let copy = "视频概览需基于字幕生成。";
  let manualAsrAction = "";
  let settingsAction = "";
  if (snapshot.switchedFromNativeVideo && fetchState === "error") {
    title = "已切换回字幕模式，当前视频字幕抓取失败";
    copy = "请在「字幕」页重新抓取字幕，或在设置页配置语音转写平台自动生成字幕。";
    settingsAction = `
      <button type="button" class="biliscript-reading-mini-btn is-primary" data-overview-action="open-transcribe-settings">前往设置</button>`;
  } else if (noSubtitleReason) {
    const notice = getAsrFailureNotice(noSubtitleReason);
    if (snapshot.switchedFromNativeVideo) {
      title = "已切换回字幕模式，当前视频暂无可用字幕";
      copy = [notice.cause, notice.remedyText].filter(Boolean).join(" ") || copy;
    } else {
      title = notice.cause || title;
      copy = notice.remedyText || copy;
    }
    const isPaidBlocked = noSubtitleReason === "asr-siliconflow-paid-blocked";
    if (canOfferManualAsrReason(noSubtitleReason)) {
      manualAsrAction = `
        <button type="button" class="biliscript-reading-mini-btn${isPaidBlocked ? "" : " is-primary"}" data-overview-action="manual-asr">使用语音转写</button>`;
    }
    if (requiresAsrSetup(noSubtitleReason)) {
      const setupLabel = isPaidBlocked ? "切换免费平台" : "前往设置";
      settingsAction = `
        <button type="button" class="biliscript-reading-mini-btn${!manualAsrAction || isPaidBlocked ? " is-primary" : ""}" data-overview-action="open-transcribe-settings">${setupLabel}</button>`;
    }
  } else if (snapshot.switchedFromNativeVideo) {
    const notice = getAsrFailureNotice(null);
    title = "已切换回字幕模式，当前视频暂无可用字幕";
    copy = notice.remedyText || copy;
    settingsAction = `
      <button type="button" class="biliscript-reading-mini-btn is-primary" data-overview-action="open-transcribe-settings">前往设置</button>`;
  }
  const normalizedTitle = title.replace(/。+$/, "");
  const actionsHtml = manualAsrAction || settingsAction
    ? `<div class="biliscript-reading-empty-actions">${manualAsrAction}${settingsAction}</div>`
    : "";
  return `
    <div class="biliscript-reading-placeholder biliscript-reading-ov-empty-card">
      <div class="biliscript-reading-placeholder-title">${escapeHtml(normalizedTitle)}</div>
      <p class="biliscript-reading-placeholder-copy">${escapeHtml(copy)}</p>
      ${actionsHtml}
    </div>
  `;
}

function buildGeneratingStrip(snapshot: Extract<ReaderOverviewSnapshot, { phase: "generating" }>): string {
  const text = snapshot.stripText || "正在生成概览…";
  return `
    <div class="biliscript-reading-ov-strip is-generating" role="status" aria-live="polite">
      <span class="biliscript-reading-ov-strip-text">${escapeHtml(text)}</span>
      <button type="button" class="biliscript-reading-mini-btn" data-overview-action="cancel">取消</button>
    </div>
    <div class="biliscript-reading-ov-track" aria-hidden="true"><div class="biliscript-reading-ov-fill"></div></div>
  `;
}

function buildGeneratingPlaceholderHtml(): string {
  return `
    <div class="biliscript-reading-placeholder is-generating">
      <p class="biliscript-reading-placeholder-copy">简介、章节与金句会出现在这里；期间可先在「字幕」页阅读。</p>
    </div>
  `;
}

function buildCancelledStrip(): string {
  return `
    <div class="biliscript-reading-ov-strip">
      <span class="biliscript-reading-ov-strip-text">已取消概览生成。</span>
      <button type="button" class="biliscript-reading-mini-btn" data-overview-action="retry">重新生成</button>
    </div>
  `;
}

function buildPartialStrip(snapshot: Extract<ReaderOverviewSnapshot, { phase: "partial" }>): string {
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

function buildErrorStrip(snapshot: Extract<ReaderOverviewSnapshot, { phase: "error" }>): string {
  const errorClass = classifyOverviewSetupError(snapshot.errorText);
  if (errorClass) {
    return `
      <div class="biliscript-reading-ov-strip is-error" role="alert">
        <span class="biliscript-reading-ov-strip-text">概览生成失败：${escapeHtml(snapshot.errorText || "未知错误")}</span>
        <button type="button" class="biliscript-reading-mini-btn is-primary" data-overview-action="setup" data-setup-class="${errorClass}">去设置</button>
      </div>
    `;
  }
  if (snapshot.permissionOrigin) {
    const granting = Boolean(snapshot.grantingPermission);
    return `
      <div class="biliscript-reading-ov-strip is-error" role="alert">
        <span class="biliscript-reading-ov-strip-text">概览生成失败：${escapeHtml(snapshot.errorText || "未知错误")}</span>
        <button type="button" class="biliscript-reading-mini-btn is-primary" data-overview-action="grant-permission"${granting ? ' disabled aria-busy="true"' : ""}>${granting ? "等待授权…" : "允许权限并重试"}</button>
      </div>
    `;
  }
  if (snapshot.nativeVideoFailed) {
    return `
      <div class="biliscript-reading-ov-strip is-error" role="alert">
        <span class="biliscript-reading-ov-strip-text">${escapeHtml(snapshot.errorText || "原生看片失败，请重试")}</span>
        <div class="biliscript-reading-ov-strip-actions">
          <button type="button" class="biliscript-reading-mini-btn is-primary" data-overview-action="retry-with-subtitle">改用字幕重试</button>
          <button type="button" class="biliscript-reading-mini-btn" data-overview-action="retry">重试</button>
        </div>
      </div>
    `;
  }
  return `
    <div class="biliscript-reading-ov-strip is-error" role="alert">
      <span class="biliscript-reading-ov-strip-text">概览生成失败：${escapeHtml(snapshot.errorText || "未知错误")}</span>
      <button type="button" class="biliscript-reading-mini-btn" data-overview-action="retry">重试</button>
    </div>
  `;
}

type OverviewResultSnapshot =
  | Extract<ReaderOverviewSnapshot, { phase: "ready" | "partial" }>
  | (Extract<ReaderOverviewSnapshot, { phase: "generating" }> & { readonly analysis: OverviewAnalysis });

function buildResultSectionsHtml(snapshot: OverviewResultSnapshot): string {
  const analysis = snapshot.analysis;

  const sections = normalizeOverviewAiSections(snapshot.sections);
  const withHours = shouldShowHoursInNote(state.clip, getClipBody());
  const chapters = (Array.isArray(analysis.chapters) ? analysis.chapters : []).filter(
    (item) => item && String(item.title || "").trim()
  );
  const quotes = (Array.isArray(analysis.quotes) ? analysis.quotes : []).filter(
    (item) => item && String(item?.content || "").trim()
  );
  const summary = String(analysis.summary || "").trim();
  const showSummary = sections.summary || Boolean(summary);
  const nativeMediaMeta =
    analysis.source === "native-media"
      ? '<span class="biliscript-reading-ov-meta" data-overview-source="native-media">原生音画</span>'
      : "";
  const summarySection = showSummary
    ? `
    <section class="biliscript-reading-ov-section">
      ${nativeMediaMeta ? `<div class="biliscript-reading-ov-h">概览${nativeMediaMeta}</div>` : ""}
      <p class="biliscript-reading-ov-summary${summary ? "" : " is-empty"}">${escapeHtml(summary || "简介暂未生成")}</p>
    </section>
  `
    : nativeMediaMeta
      ? `
    <section class="biliscript-reading-ov-section">
      <div class="biliscript-reading-ov-h">概览${nativeMediaMeta}</div>
    </section>
  `
      : "";
  const nativeChapters = normalizeChapters(state.clip.chapters);
  const nativeChapterSource =
    !snapshot.aiChapters && nativeChapters.length > 0
      ? normalizeChapterSource(nativeChapters[0]?.source)
      : null;
  const chapterMeta = nativeChapterSource
    ? `<span class="biliscript-reading-ov-meta" data-overview-chapter-source="${nativeChapterSource}">${nativeChapterSource === "description" ? "简介时间轴" : "视频分段"}</span>`
    : "";
  const showQuotes = sections.quotes || quotes.length > 0;
  const quotesEmptyNote = quotes.length === 0 ? '<div class="biliscript-reading-ov-empty">没有可用的金句。</div>' : "";
  const quotesSection = showQuotes
    ? `
    <section class="biliscript-reading-ov-section">
      <div class="biliscript-reading-ov-h">金句</div>
      ${quotesEmptyNote}${quotes.map((item) => quoteCardHtml(item, withHours)).join("")}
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
      <section class="biliscript-reading-ov-section">
        <div class="biliscript-reading-ov-h">章节</div>
        <div class="biliscript-reading-ov-empty">没有可用的章节。</div>
      </section>
    `;
    } else {
      const chapterBlocks = chapters.map((item) => chapterCardHtml(item, withHours)).join("");
      const missingCount = sections.chapters ? chapters.filter((item) => item.missingSummary).length : 0;
      const missingStrip = missingCount
        ? `
    <div class="biliscript-reading-ov-strip is-partial">
      <span class="biliscript-reading-ov-strip-text">有 ${missingCount} 个章节缺少小结。</span>
      <button type="button" class="biliscript-reading-mini-btn" data-overview-action="retry">重新生成</button>
    </div>`
        : "";
      chaptersSection = `
    <section class="biliscript-reading-ov-section">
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

function chapterCardHtml(item: AnalysisChapter, withHours: boolean): string {
  const from = Number(item.from) || 0;
  const to = Number(item.to) || 0;
  const desc = String(item.summary || "").trim();
  const descHtml = desc
    ? `<span class="biliscript-reading-ov-chapter-desc">${escapeHtml(desc)}</span>`
    : item.missingSummary
      ? `<span class="biliscript-reading-ov-chapter-desc is-missing">本章概括缺失</span>`
      : "";
  return `
    <button type="button" class="biliscript-reading-ov-chapter" data-seconds="${from}" data-to="${to}">
      <span class="biliscript-reading-time">${escapeHtml(formatClock(from, { hours: withHours ? "always" : "never" }))}</span>
      <span class="biliscript-reading-ov-chapter-copy">
        <span class="biliscript-reading-ov-chapter-title">${escapeHtml(String(item.title))}</span>
        ${descHtml}
      </span>
    </button>
  `;
}

function quoteCardHtml(item: AnalysisQuote, withHours: boolean): string {
  const from = Number(item?.from) || 0;
  const content = String(item?.content || "").trim();
  if (!content) {
    return "";
  }
  return `
    <button type="button" class="biliscript-reading-ov-quote" data-seconds="${from}">
      <span class="biliscript-reading-ov-quote-text">${escapeHtml(content)}</span>
      <span class="biliscript-reading-ov-quote-foot">
        <span class="biliscript-reading-ov-quote-seek">
          <span class="biliscript-reading-ov-quote-play" aria-hidden="true">${READING_PLAY_ICON}</span>
          <span class="biliscript-reading-time">${escapeHtml(formatClock(from, { hours: withHours ? "always" : "never" }))}</span>
        </span>
        <span class="biliscript-reading-ov-quote-actions">
          <span class="biliscript-reading-ov-quote-share" role="button" tabindex="0" data-overview-action="share-quote" data-quote="${escapeHtml(content)}" aria-label="分享金句卡片" title="分享金句卡片">${READING_SHARE_ICON}</span>
          <span class="biliscript-reading-ov-quote-copy" role="button" tabindex="0" data-overview-action="copy-quote" data-quote="${escapeHtml(content)}" data-seconds="${from}" aria-label="复制该金句" title="复制该金句">${READING_COPY_ICON}</span>
        </span>
      </span>
    </button>
  `;
}

export function onReadingOverviewClick(event: MouseEvent, actions?: OverviewUiActions): void {
  const hadSelection = hadSelectionOnOverviewPointerDown;
  hadSelectionOnOverviewPointerDown = false;
  const currentActions = actions || registeredActions;
  const eventTarget = isElementNode(event.target) ? event.target : null;
  const target = eventTarget?.closest<HTMLElement>("[data-overview-action]");
  if (target) {
    const action = target.dataset.overviewAction || "";
    if (action === "generate") {
      if (currentActions?.generate) {
        currentActions.generate();
      } else {
        currentActions?.retry();
      }
      return;
    }
    if (action === "retry-failed" || action === "retry" || action === "refresh") {
      currentActions?.retry();
      return;
    }
    if (action === "grant-permission") {
      currentActions?.grantPermission?.();
      return;
    }
    if (action === "retry-with-subtitle") {
      currentActions?.retryWithSubtitle?.();
      return;
    }
    if (action === "export-note") {
      void exportOverviewNote(target);
      return;
    }
    if (action === "cancel") {
      currentActions?.cancel();
      return;
    }
    if (action === "setup") {
      const errorClass = target.dataset.setupClass;
      if (
        errorClass === "no-provider" ||
        errorClass === "missing-key" ||
        errorClass === "no-model"
      ) {
        currentActions?.setup(errorClass);
      }
      return;
    }
    if (action === "manual-asr") {
      const button = isHtmlButton(target) ? target : null;
      if (button?.disabled) {
        return;
      }
      if (button) {
        button.disabled = true;
        button.setAttribute("aria-busy", "true");
      }
      showOverviewManualAsrError("");
      const expectedBody = activeById(ids.readingOverviewBody);
      void requestReaderManualAsr({
        isStillActive: () => {
          const currentBody = activeById(ids.readingOverviewBody);
          return !expectedBody || currentBody === expectedBody;
        },
        ...(currentActions?.openTranscribeSettings
          ? { onNotConfigured: () => currentActions.openTranscribeSettings() }
          : {}),
        onError: (message) => {
          showOverviewManualAsrError(message);
        }
      }).finally(() => {
        if (button && button.isConnected) {
          button.disabled = false;
          button.removeAttribute("aria-busy");
        }
      });
      return;
    }
    if (action === "open-transcribe-settings") {
      currentActions?.openTranscribeSettings();
      return;
    }
    if (action === "open-overview-settings") {
      currentActions?.openOverviewSettings?.();
      return;
    }
    if (action === "toggle-native-video") {
      currentActions?.toggleNativeVideo?.();
      return;
    }
    if (action === "copy-quote") {
      void copyQuoteToClipboard(target);
      return;
    }
    if (action === "share-quote") {
      const quote = target.dataset.quote || "";
      openQuoteShareModal({ content: quote, triggerEl: target });
      return;
    }
    return;
  }

  const seekTarget = isElementNode(event.target)
    ? event.target.closest<HTMLElement>(
        ".biliscript-reading-ov-chapter, .biliscript-reading-ov-quote"
      )
    : null;
  if (!seekTarget) {
    return;
  }
  if (hadSelection || getActiveReaderWindow().getSelection()?.toString().trim()) {
    return;
  }
  jumpReadingTarget(seekTarget.dataset.seconds ?? 0);
}

function showOverviewManualAsrError(message: string): void {
  const body = activeById(ids.readingOverviewBody);
  if (!body) {
    return;
  }
  const text = message.trim();
  const existing = body.querySelector<HTMLElement>("[data-overview-manual-asr-error='1']");
  if (!text) {
    existing?.remove();
    return;
  }
  const doc = resolveNodeDocument(body);
  const strip = existing ?? doc.createElement("div");
  strip.className = "biliscript-reading-ov-strip is-error";
  strip.setAttribute("role", "alert");
  strip.dataset.overviewManualAsrError = "1";
  let textEl = strip.querySelector<HTMLElement>(".biliscript-reading-ov-strip-text");
  if (!textEl) {
    textEl = doc.createElement("span");
    textEl.className = "biliscript-reading-ov-strip-text";
    strip.replaceChildren(textEl);
  }
  textEl.textContent = text;
  if (!existing) {
    body.prepend(strip);
  }
}

async function exportOverviewNote(button: HTMLElement): Promise<void> {
  if (button.dataset.exporting === "1") {
    return;
  }
  button.dataset.exporting = "1";
  const btn = isHtmlButton(button) ? button : null;
  if (btn) {
    btn.disabled = true;
  }
  button.classList.add("is-loading");
  button.setAttribute("aria-busy", "true");
  const visual = getNoteExportActionVisual(state.settings?.noteExportTarget);
  try {
    const result = await dispatchNoteExport();
    if (result.ok) {
      const successVisual = getNoteExportActionVisual(result.target ?? visual.target);
      flashCopySuccess(button, {
        originalSvg: successVisual.icon,
        originalLabel: successVisual.label,
        copiedLabel: successVisual.successLabel
      });
    } else {
      flashCopyFailure(button, {
        originalLabel: visual.label,
        failedLabel: visual.failedLabel
      });
    }
  } catch {
    flashCopyFailure(button, {
      originalLabel: visual.label,
      failedLabel: visual.failedLabel
    });
  } finally {
    delete button.dataset.exporting;
    if (btn) {
      btn.disabled = false;
    }
    button.classList.remove("is-loading");
    button.removeAttribute("aria-busy");
  }
}

async function copyQuoteToClipboard(quoteEl: HTMLElement): Promise<void> {
  const seconds = Number(quoteEl.dataset.seconds) || 0;
  const content = quoteEl.dataset.quote || "";
  const hours = shouldShowHoursInNote(state.clip, getClipBody()) ? "always" : "never";
  const text = `${formatClock(seconds, { hours })} 「${content}」`;
  if (!content) {
    flashCopyFailure(quoteEl, { originalLabel: "复制该金句" });
    return;
  }

  try {
    await writeActiveClipboardText(text, resolveNodeWindow(quoteEl));
    flashCopySuccess(quoteEl, {
      originalSvg: READING_COPY_ICON,
      originalLabel: "复制该金句",
      sweepTarget: quoteEl.closest<HTMLElement>(".biliscript-reading-ov-quote")
    });
  } catch {
    flashCopyFailure(quoteEl, { originalLabel: "复制该金句" });
  }
}
