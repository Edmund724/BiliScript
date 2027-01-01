import { ensureSummarizeChain } from "../../subtitle/lazy.js";
import { getErrorMessage } from "@biliscript/core/shared/error-helpers";
import { logWarn } from "@biliscript/core/shared/logging";
import { state } from "@biliscript/reader/state/page-state";
import { activeById, getActiveReaderWindow } from "@biliscript/reader/shared/active-host";
import {
  isElementNode,
  isHtmlButton,
  isTextNode,
  requireActiveById,
  resolveCreationDocument,
  resolveNodeDocument,
  setInnerHtmlPreservingOpenerRealm
} from "@biliscript/reader/shared/cross-doc";
import { escapeHtml } from "@biliscript/core/shared/string-utils";

import {
  canOfferManualAsrReason,
  getAsrFailureNotice,
  requiresAsrSetup
} from "@biliscript/core/settings/asr-failure-notice";
import { shouldAutoTranscribeOnDemand } from "@biliscript/core/settings/validators";
import { classifyOverviewSetupError, type OverviewSetupErrorClass } from "@biliscript/core/settings/overview-setup-error";
import { getSiteCapabilities } from "@biliscript/reader/shared/site";
import {
  buildCancelledStrip,
  buildGeneratingPlaceholderHtml,
  buildGeneratingStrip,
  buildPartialStrip,
  buildOfficialSummaryHtml,
  buildChapterSkeletonSectionHtml,
  buildResultSectionsHtml,
  resolveZeroTokenChapterSkeleton
} from "@biliscript/reader/views/overview-ui";
import {
  hasAnyOverviewAiSection,
  normalizeOverviewAiSections
} from "@biliscript/core/shared/overview-sections";
import { dispatchNoteExport } from "../../notes/export-actions.js";
import { getNoteExportActionVisual, syncNoteExportIconButton } from "@biliscript/reader/ui/note-export-visual";
import { renderUiIcon } from "@biliscript/reader/ui/icon-registry";
import { toggleReadingSpeech } from "../speech.js";
import { pinOpenerRealmWrappers } from "../window/detached.js";
import { flashCopyFailure, flashCopySuccess } from "@biliscript/reader/ui/copy-feedback";
import { collapseBanner } from "@biliscript/reader/ui/banner-motion";
import { bindScrollTopRecede, syncScrollTopRecedeState } from "@biliscript/reader/ui/spring-motion";
import { ids } from "@biliscript/reader/shared/dom-ids";
import { isReaderTranscribing } from "../subtitle/transcribe-banner.js";
import { jumpReadingTarget, syncReadingOverviewActiveChapter } from "../sync.js";
import { withReader } from "../../ui/reader-gate.js";
import { requestReaderManualAsr } from "../../asr/asr-trigger.js";
import {
  NATIVE_VIDEO_ACTIVE_NOTICE,
  syncNativeVideoToggleBar,
  type NativeVideoStateSnapshot
} from "../native-video-state.js";
import type { ReaderOverviewSnapshot } from "./coordinator.js";

export interface OverviewUiActions {
  generate?: () => void;
  deep?: () => void;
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

export function buildOverviewExportButtonHtml(): string {
  const visual = getNoteExportActionVisual(state.settings?.noteExportTarget);
  return `<button id="${ids.readingOverviewExportBtn}" type="button" class="biliscript-reading-chat-more-item" data-overview-action="export-note" data-note-target="${visual.target}" title="${visual.label}" aria-label="${visual.label}" hidden>${visual.icon}</button>`;
}

const OVERVIEW_SPEECH_CONTENT = ".biliscript-reading-ov-summary:not(.is-empty), .biliscript-reading-ov-chapter-title, .biliscript-reading-ov-chapter-desc:not(.is-missing), .biliscript-reading-ov-community-item";

function readOverview(button: HTMLButtonElement, area: HTMLElement): void {
  const content = area.querySelectorAll<HTMLElement>(OVERVIEW_SPEECH_CONTENT);
  toggleReadingSpeech(button, Array.from(content, block => block.innerText || block.textContent).join("\n"));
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
    const target = isElementNode(event.target)
      ? event.target.closest('[data-overview-action="toggle-native-video"]')
      : null;
    if (!target) {
      return;
    }
    withReader("overview native video toggle", (reader) => reader.onReadingOverviewClick(event));
  });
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

function overviewKey(node: Element): string {
  if (node.matches(".biliscript-reading-ov-chapter")) return "chapter:" + node.getAttribute("data-seconds");
  return node.getAttribute("data-overview-section") ?? node.className;
}

function updateOverviewBlocks(parent: Element, next: ParentNode): void {
  const incoming = Array.from(next.children);
  const keys = new Set(incoming.map(overviewKey));
  for (const child of Array.from(parent.children)) {
    if (!keys.has(overviewKey(child))) child.remove();
  }
  let current = parent.firstElementChild;
  for (const block of incoming) {
    if (!current || overviewKey(current) !== overviewKey(block)) {
      if (block.ownerDocument !== parent.ownerDocument) pinOpenerRealmWrappers(block);
      parent.insertBefore(block, current);
      continue;
    }
    const previous = current;
    current = previous.nextElementSibling;
    if (previous.isEqualNode(block)) continue;
    if (block.matches(".biliscript-reading-ov-chapter")) {
      const to = block.getAttribute("data-to");
      if (to !== null) previous.setAttribute("data-to", to);
      updateOverviewBlocks(previous, block);
    } else if (block.matches("[data-overview-section='chapters'], [data-overview-section='summary']")) {
      previous.className = block.className;
      for (const name of ["data-chapter-source", "data-chapter-skeleton"]) {
        const value = block.getAttribute(name);
        if (value !== null) previous.setAttribute(name, value);
        else previous.removeAttribute(name);
      }
      updateOverviewBlocks(previous, block);
    } else {
      if (block.ownerDocument !== parent.ownerDocument) pinOpenerRealmWrappers(block);
      previous.replaceWith(block);
    }
  }
  while (current) {
    const extra = current;
    current = extra.nextElementSibling;
    extra.remove();
  }
}

const lastOverview = new WeakMap<HTMLElement, ReaderOverviewSnapshot>();

function appendPreviewText(body: HTMLElement, previous: ReaderOverviewSnapshot, next: ReaderOverviewSnapshot): boolean {
  if (previous.phase !== "generating" || next.phase !== "generating" || !previous.preview || !next.preview ||
      next.chapterDanmaku !== previous.chapterDanmaku || next.preview.chapters !== previous.preview.chapters ||
      next.preview.hasConclusion !== previous.preview.hasConclusion ||
      next.directory !== previous.directory || !next.preview.summary.startsWith(previous.preview.summary)) return false;
  const text = body.querySelector(".biliscript-reading-ov-summary")?.firstChild;
  const summary = next.preview.summary.trim();
  if (!isTextNode(text) || !summary.startsWith(text.data)) return false;
  text.appendData(summary.slice(text.length));
  updateGeneratingStripText(next.stripText);
  return true;
}

export function renderReadingOverview(snapshot: ReaderOverviewSnapshot): void {
  const sections = normalizeOverviewAiSections(snapshot.sections);
  syncOverviewNativeVideoBar(hasAnyOverviewAiSection(sections) ? snapshot.nativeVideo : undefined);
  const body = activeById(ids.readingOverviewBody);
  if (!body) return;
  const previous = lastOverview.get(body);
  lastOverview.set(body, snapshot);
  if (previous && snapshot.generatedFor && snapshot.generatedFor === previous.generatedFor) {
    if (appendPreviewText(body, previous, snapshot)) return;
    const next = resolveCreationDocument(body).createElement("div");
    next.innerHTML = buildOverviewBodyHtml(snapshot);
    updateOverviewBlocks(body, next);
  } else {
    pinOpenerRealmWrappers(setInnerHtmlPreservingOpenerRealm(body, buildOverviewBodyHtml(snapshot)));
  }
  bindScrollTopRecede(body);
  syncScrollTopRecedeState(body);
  syncOverviewExportButton({ visible: Boolean(snapshot.analysis) });
  const speech = activeById(ids.readingOverviewSpeechBtn, "button");
  if (speech) speech.hidden = !body.querySelector(OVERVIEW_SPEECH_CONTENT);
  syncReadingOverviewActiveChapter(undefined, true);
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
  const skeleton = snapshot.analysis || (snapshot.phase === "generating" && snapshot.directory)
    ? null : resolveZeroTokenChapterSkeleton();
  const official = snapshot.officialSummary
    ? buildOfficialSummaryHtml(snapshot.officialSummary, sections, skeleton ? undefined : snapshot.chapterDanmaku)
    : "";
  const fallback = official + (skeleton ? buildChapterSkeletonSectionHtml(skeleton, snapshot.chapterDanmaku) : "");
  const retained = () => snapshot.analysis && (snapshot.phase === "error" || snapshot.phase === "cancelled")
    ? buildResultSectionsHtml({ ...snapshot, analysis: snapshot.analysis })
    : fallback;
  switch (snapshot.phase) {
    case "empty":
      if (!hasAnyAi) {
        return fallback
          ? buildAllAiDisabledStripHtml() + fallback
          : buildAllAiDisabledEmptyCardHtml();
      }
      return nativeNoticeStrip + buildEmptyStateHtml(snapshot) + fallback;
    case "generating":
      return (
        nativeNoticeStrip +
        buildGeneratingStrip(snapshot) +
        (snapshot.analysis
          ? buildResultSectionsHtml({ ...snapshot, analysis: snapshot.analysis })
          : buildGeneratingPlaceholderHtml(snapshot.directory ?? skeleton?.chapters ?? [], sections, !!snapshot.titlesOnly,
            snapshot.preview, snapshot.chapterDanmaku))
      );
    case "partial":
      return nativeNoticeStrip + communityNoticeStrips + buildPartialStrip(snapshot) + buildResultSectionsHtml(snapshot);
    case "error":
      return nativeNoticeStrip + buildErrorStrip(snapshot) + retained();
    case "cancelled":
      return nativeNoticeStrip + buildCancelledStrip(snapshot) + retained();
    case "ready":
      return nativeNoticeStrip + communityNoticeStrips + buildResultSectionsHtml(snapshot);
    case "idle":
      return nativeNoticeStrip + communityNoticeStrips + buildIdleStateHtml(snapshot, fallback);
    default: {
      const _exhaustive: never = snapshot;
      return _exhaustive;
    }
  }
}

function buildAllAiDisabledStripHtml(): string {
  return `
    <div class="biliscript-reading-ov-strip" role="status" aria-live="polite">
      <span class="biliscript-reading-ov-strip-text">已关闭全部 AI 概览内容</span>
      <button type="button" class="biliscript-reading-mini-btn is-primary" data-overview-action="open-overview-settings">前往设置</button>
    </div>
  `;
}

function buildAllAiDisabledEmptyCardHtml(): string {
  return `
    <div class="biliscript-reading-placeholder biliscript-reading-ov-empty-card">
      <div class="biliscript-reading-placeholder-title">已关闭全部 AI 概览内容</div>
      <div class="biliscript-reading-empty-actions">
        <button type="button" class="biliscript-reading-mini-btn is-primary" data-overview-action="open-overview-settings">前往设置</button>
      </div>
    </div>
  `;
}

function buildIdleStateHtml(
  snapshot: Extract<ReaderOverviewSnapshot, { phase: "idle" }>,
  fallback: string
): string {
  const sections = normalizeOverviewAiSections(snapshot.sections);
  const hasAnyAi = hasAnyOverviewAiSection(sections);

  if (!hasAnyAi) {
    if (fallback) {
      return buildAllAiDisabledStripHtml() + fallback;
    }
    return buildAllAiDisabledEmptyCardHtml();
  }

  if (fallback) {
    return `
      <div class="biliscript-reading-ov-strip">
        <span class="biliscript-reading-ov-strip-text">${snapshot.officialSummary ? "自定义概览未生成" : "AI 概览未生成"}</span>
        <button type="button" class="biliscript-reading-mini-btn is-primary" data-overview-action="generate">生成 AI 概览</button>
      </div>
      ${fallback}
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
        <div class="biliscript-reading-placeholder-title">${autoGenerate || snapshot.pendingManualOverview ? "字幕就绪后自动生成概览" : "字幕转写中，就绪后可生成概览"}</div>
      </div>
    `;
  }
  if (fetchState === "loading") {
    return `
      <div class="biliscript-reading-placeholder biliscript-reading-ov-empty-card">
        <div class="biliscript-reading-placeholder-title">${autoGenerate || snapshot.pendingManualOverview ? "字幕抓取中，就绪后自动生成" : "字幕抓取中，就绪后可生成"}</div>
      </div>
    `;
  }
  let title = "该视频没有可用字幕";
  let copy = "视频概览需基于字幕生成。";
  let retryFetchAction = "";
  let manualAsrAction = "";
  let settingsAction = "";
  if (fetchState === "error") {
    title = snapshot.switchedFromNativeVideo
      ? "已切换回字幕模式，当前视频字幕抓取失败"
      : "当前视频字幕抓取失败";
    copy = snapshot.switchedFromNativeVideo
      ? "请重试抓取，或配置语音转写平台。"
      : "请重试抓取。";
    retryFetchAction = `
      <button type="button" class="biliscript-reading-mini-btn is-primary" data-overview-action="retry-fetch">重新抓取</button>`;
    if (snapshot.switchedFromNativeVideo) {
      settingsAction = `
        <button type="button" class="biliscript-reading-mini-btn" data-overview-action="open-transcribe-settings">前往设置</button>`;
    }
  } else if (noSubtitleReason) {
    const notice = getAsrFailureNotice(noSubtitleReason);
    const isOnDemandIdleEmpty =
      noSubtitleReason === "asr-disabled" &&
      !snapshot.switchedFromNativeVideo &&
      shouldAutoTranscribeOnDemand(state.settings?.asrAutoFallback);
    if (isOnDemandIdleEmpty) {
      title = "当前视频无字幕";
      copy = "点击将自动转写并生成概览。";
      manualAsrAction = `
        <button type="button" class="biliscript-reading-mini-btn is-primary" data-overview-action="generate">生成概览</button>`;
      settingsAction = `
        <button type="button" class="biliscript-reading-mini-btn" data-overview-action="open-transcribe-settings">前往设置</button>`;
    } else {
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
    }
  } else if (snapshot.switchedFromNativeVideo) {
    const notice = getAsrFailureNotice(null);
    title = "已切换回字幕模式，当前视频暂无可用字幕";
    copy = notice.remedyText || copy;
    settingsAction = `
      <button type="button" class="biliscript-reading-mini-btn is-primary" data-overview-action="open-transcribe-settings">前往设置</button>`;
  }
  const normalizedTitle = title.replace(/。+$/, "");
  const actionsHtml = retryFetchAction || manualAsrAction || settingsAction
    ? `<div class="biliscript-reading-empty-actions">${retryFetchAction}${manualAsrAction}${settingsAction}</div>`
    : "";
  return `
    <div class="biliscript-reading-placeholder biliscript-reading-ov-empty-card">
      <div class="biliscript-reading-placeholder-title">${escapeHtml(normalizedTitle)}</div>
      <p class="biliscript-reading-placeholder-copy">${escapeHtml(copy)}</p>
      ${actionsHtml}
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

export function onReadingOverviewClick(event: MouseEvent, actions?: OverviewUiActions): void {
  const hadSelection = hadSelectionOnOverviewPointerDown;
  hadSelectionOnOverviewPointerDown = false;
  const currentActions = actions || registeredActions;
  const eventTarget = isElementNode(event.target) ? event.target : null;
  const overviewSpeech = eventTarget?.closest<HTMLButtonElement>('button[data-speech-action="overview"]');
  if (overviewSpeech) {
    const area = overviewSpeech.closest<HTMLElement>(".biliscript-reading-overview");
    if (area) readOverview(overviewSpeech, area);
    return;
  }
  const speech = eventTarget?.closest<HTMLButtonElement>('button[data-speech-action="chapter"]');
  const chapter = speech?.closest<HTMLElement>(".biliscript-reading-ov-chapter");
  if (speech && chapter) return readOverview(speech, chapter);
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
    if (action === "retry-fetch") {
      const button = isHtmlButton(target) ? target : null;
      if (button?.disabled || target.getAttribute("aria-busy") === "true") {
        return;
      }
      if (button) {
        button.disabled = true;
        button.setAttribute("aria-busy", "true");
      }
      showOverviewManualAsrError("");
      void ensureSummarizeChain()
        .then((chain) => chain.refreshClip({ forceRefresh: true }))
        .catch((error) => {
          showOverviewManualAsrError(`重新抓取字幕失败：${getErrorMessage(error)}`);
          logWarn("[BILISCRIPT] overview retry fetch clip failed", error);
        })
        .finally(() => {
          if (button && button.isConnected) {
            button.disabled = false;
            button.removeAttribute("aria-busy");
          }
        });
      return;
    }
    if (action === "retry-failed" || action === "retry" || action === "refresh") {
      currentActions?.retry();
      return;
    }
    if (action === "deep") {
      currentActions?.deep?.();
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
    return;
  }

  const seekTarget = eventTarget?.closest<HTMLElement>(".biliscript-reading-ov-quote, .biliscript-reading-ov-hotspot")
    ?? eventTarget?.closest(".biliscript-reading-ov-chapter-seek")?.closest<HTMLElement>(".biliscript-reading-ov-chapter");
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
