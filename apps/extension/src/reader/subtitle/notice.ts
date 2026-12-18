import { activeById, onActiveHostChange } from "@biliscript/reader/shared/active-host";
import { resolveCreationDocument, resolveNodeWindow } from "@biliscript/reader/shared/cross-doc";
import {
  getAsrFailureNotice,
  type AsrFailureDetailInput
} from "@biliscript/core/settings/asr-failure-notice";
import type { NoSubtitleReason } from "@biliscript/reader/state/page-state";
import {
  animateBannerTextCrossFade,
  collapseBanner,
  expandBanner,
  isBannerVisuallyOpen
} from "@biliscript/reader/ui/banner-motion";
import { registerDetachedDocumentCleanup } from "../window/detached.js";
import { ids } from "@biliscript/reader/shared/dom-ids";

export const SUBTITLE_NOTICE_AUTO_HIDE_MS = 6000;
export const YOUTUBE_CAPTIONS_UNAVAILABLE_NOTICE =
  "未能获取该 YouTube 视频的字幕正文，请在视频播放器底部开启原生 CC 字幕开关后重试。";

const noticeTimers = new Map<HTMLElement, () => void>();
let cleanupBound = false;

function cancelAutoHide(node: HTMLElement): void {
  const cancel = noticeTimers.get(node);
  if (cancel) {
    noticeTimers.delete(node);
    cancel();
  }
}

function clearAllNoticeTimers(docFilter?: Document | null): void {
  for (const [node, cancel] of [...noticeTimers.entries()]) {
    if (docFilter && node.ownerDocument !== docFilter) {
      continue;
    }
    noticeTimers.delete(node);
    cancel();
  }
}

function ensureNoticeCleanup(): void {
  if (cleanupBound) return;
  cleanupBound = true;
  onActiveHostChange(() => {
    clearAllNoticeTimers();
  });
  registerDetachedDocumentCleanup((doc) => {
    clearAllNoticeTimers(doc);
  });
}

function ensureSubtitleNoticeTextEl(node: HTMLElement): HTMLElement {
  const existing = node.querySelector<HTMLElement>(":scope > .biliscript-reading-subtitle-notice-text");
  if (existing) {
    return existing;
  }
  const doc = resolveCreationDocument(node);
  const span = doc.createElement("span");
  span.className = "biliscript-reading-subtitle-notice-text";
  span.textContent = node.textContent ?? "";
  node.replaceChildren(span);
  return span;
}

function scheduleAutoHide(node: HTMLElement, textEl: HTMLElement): void {
  const win = resolveNodeWindow(node);
  let active = true;
  let winTimer: number | null = null;
  let globalTimer: ReturnType<typeof setTimeout> | null = null;
  let timerWin: Window | null = null;

  const fire = () => {
    if (!active) return;
    active = false;
    noticeTimers.delete(node);
    collapseBanner(node, {
      onCollapsed: () => {
        textEl.textContent = "";
      }
    });
  };

  try {
    if (win && win.closed !== true && typeof win.setTimeout === "function") {
      timerWin = win;
      winTimer = win.setTimeout(fire, SUBTITLE_NOTICE_AUTO_HIDE_MS);
    } else {
      globalTimer = setTimeout(fire, SUBTITLE_NOTICE_AUTO_HIDE_MS);
    }
  } catch {
    timerWin = null;
    winTimer = null;
    globalTimer = setTimeout(fire, SUBTITLE_NOTICE_AUTO_HIDE_MS);
  }

  noticeTimers.set(node, () => {
    if (!active) return;
    active = false;
    const targetWin = timerWin;
    const targetWinTimer = winTimer;
    const targetGlobalTimer = globalTimer;
    timerWin = null;
    winTimer = null;
    globalTimer = null;
    if (targetWinTimer !== null && targetWin) {
      try {
        targetWin.clearTimeout(targetWinTimer);
        return;
      } catch {
      }
    }
    try {
      if (targetGlobalTimer !== null) {
        clearTimeout(targetGlobalTimer);
      } else if (targetWinTimer !== null) {
        clearTimeout(targetWinTimer);
      }
    } catch {
    }
  });
}

export function resolveNoSubtitleNoticeText(
  reason: NoSubtitleReason,
  detail?: AsrFailureDetailInput | null
): string {
  if (reason === "youtube-captions-unavailable") {
    return YOUTUBE_CAPTIONS_UNAVAILABLE_NOTICE;
  }
  const notice = getAsrFailureNotice(reason, detail);
  return [notice.cause, notice.remedyText, notice.detail].filter(Boolean).join(" ");
}

export function showSubtitleNotice(text: string | number | null | undefined): void {
  ensureNoticeCleanup();
  const node = activeById(ids.readingSubtitleNotice);
  if (!node) {
    return;
  }
  const next = String(text ?? "").trim();
  const textEl = ensureSubtitleNoticeTextEl(node);
  cancelAutoHide(node);

  if (!next) {
    collapseBanner(node, {
      onCollapsed: () => {
        textEl.textContent = "";
      }
    });
    return;
  }

  const wasOpen = isBannerVisuallyOpen(node);
  const prevText = textEl.textContent ?? "";
  textEl.textContent = next;
  if (wasOpen) {
    if (prevText !== next) {
      animateBannerTextCrossFade(textEl);
    }
  } else {
    expandBanner(node);
  }
  scheduleAutoHide(node, textEl);
}

export function showNoSubtitleNotice(
  reason: NoSubtitleReason,
  detail?: AsrFailureDetailInput | null
): void {
  showSubtitleNotice(resolveNoSubtitleNoticeText(reason, detail));
}

export function clearSubtitleNotice(): void {
  showSubtitleNotice("");
}
