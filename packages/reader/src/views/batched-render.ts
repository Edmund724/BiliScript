import { escapeHtml } from "@biliscript/core/shared/string-utils";
import { formatClock } from "@biliscript/core/shared/clock-text";
import { clipState, state } from "../state/page-state.js";
import { isReaderTranscribing } from "../state/transcribing.js";
import {
  scheduleMigratingFrame,
  type MigratingFrameHandle,
} from "../shared/cross-doc.js";
import { secondaryAlignmentFor } from "../subtitle/alignment.js";
import { speechButton } from "../ui/speech-button.js";
import { READING_EDIT_ICON, READING_PLAY_ICON } from "../ui/reading-icons.js";
import type { ReadingSubtitleItem } from "../subtitle/items.js";
import {
  SUBTITLE_ITEM_CLASS,
  SUBTITLE_SUBTEXT_CLASS,
  SUBTITLE_TEXT_CLASS,
  registerSubtitleItem
} from "./subtitle-item-dom.js";

const SUBTITLE_FIRST_BATCH = 120;
const TRANSCRIPT_APPEND_BATCH = 200;
export const SUBTITLE_SCROLL_EXIT_LITE_ATTR = "data-scroll-exit-lite";
export const SUBTITLE_SCROLL_EXIT_LITE_THRESHOLD = 120;

export function syncSubtitleScrollExitLiteState(
  listEl: HTMLElement | null | undefined,
  itemCount: number
): void {
  if (!listEl) {
    return;
  }
  if (itemCount >= SUBTITLE_SCROLL_EXIT_LITE_THRESHOLD) {
    if (listEl.getAttribute(SUBTITLE_SCROLL_EXIT_LITE_ATTR) !== "1") {
      listEl.setAttribute(SUBTITLE_SCROLL_EXIT_LITE_ATTR, "1");
    }
    return;
  }
  if (listEl.hasAttribute(SUBTITLE_SCROLL_EXIT_LITE_ATTR)) {
    listEl.removeAttribute(SUBTITLE_SCROLL_EXIT_LITE_ATTR);
  }
}

interface SubtitleAppendTask {
  listEl: HTMLElement;
  items: ReadingSubtitleItem[];
  cursor: number;
  withHours: boolean;
}

let subtitleAppendTask: SubtitleAppendTask | null = null;
let subtitleAppendRaf: MigratingFrameHandle | null = null;
let calibrationRaf: MigratingFrameHandle | null = null;

const SECONDARY_LOADING_TEXT = "译文加载中…";
const SECONDARY_FAIL_TEXT = "译文加载失败";

type ReadingSubtextState = "ready" | "loading" | "fail";

interface ReadingSubtext {
  text: string;
  state: ReadingSubtextState;
}

function resolveReadingSubtext(item: ReadingSubtitleItem): ReadingSubtext | null {
  if (isReaderTranscribing()) {
    return null;
  }
  if (!state.settings.bilingualSubtitles) {
    return null;
  }
  const slot = clipState.secondarySubtitle;
  if (!slot) {
    return null;
  }
  if (slot.state === "loading") {
    return { text: SECONDARY_LOADING_TEXT, state: "loading" };
  }
  if (slot.state === "error") {
    return { text: SECONDARY_FAIL_TEXT, state: "fail" };
  }
  if (slot.state !== "ready") {
    return null;
  }
  const body = slot.body;
  if (!Array.isArray(body) || body.length === 0) {
    return null;
  }
  const text = secondaryAlignmentFor(body).query(item);
  return text ? { text, state: "ready" } : null;
}

function buildReadingSubtextHtml(subtext: ReadingSubtext | null, translatedSpeech: string): string {
  if (!subtext) {
    return "";
  }
  return `<span class="${SUBTITLE_SUBTEXT_CLASS}" data-state="${subtext.state}">${escapeHtml(
    subtext.text
  )}${translatedSpeech}</span>`;
}

const speakOriginal = speechButton("original");
const speakTranslation = speechButton("translation");

export function buildReadingSubtitleItemHtml(item: ReadingSubtitleItem, withHours: boolean) {
  const subtext = resolveReadingSubtext(item);
  const translatedSpeech = subtext?.state === "ready" ? speakTranslation : "";
  const subtextHtml = buildReadingSubtextHtml(subtext, translatedSpeech);
  const mainHtml = escapeHtml(item.content);
  const time = escapeHtml(formatClock(item.from, { hours: withHours ? "always" : "never" }));
  const editable = !isReaderTranscribing() && Boolean(clipState.selectedSubtitleId);
  const reviewLabel = item.reviewLabel ?? (item.ocrUncertain ? "存疑" : "");
  const reviewBadge = reviewLabel
    ? `<span class="biliscript-subtitle-review-badge">${reviewLabel}</span>`
    : "";
  const reviewClass = reviewLabel ? " biliscript-ocr-uncertain" : "";
  const reviewAttrs = reviewLabel
    ? ` data-ocr-at="${item.from}" data-ocr-end="${item.to}"`
    : "";
  const editButton = editable
    ? `<button type="button" class="biliscript-subtitle-edit-btn${reviewClass}"${reviewAttrs} data-edit-subtitle title="编辑" aria-label="编辑 ${time} 的字幕${reviewLabel ? `（${reviewLabel}）` : ""}">${READING_EDIT_ICON}</button>`
    : "";
  const translationFirst = state.settings.bilingualDisplayOrder === "translation-first";
  const orderAttr = translationFirst && subtextHtml ? ' data-bilingual-order="translation-first"' : "";
  const textBodyHtml =
    subtextHtml && translationFirst
      ? `${subtextHtml}${mainHtml}`
      : `${mainHtml}${subtextHtml}`;
  return `
    <div
      class="${SUBTITLE_ITEM_CLASS}"
      tabindex="-1"
      data-index="${item.index}"
      data-subtitle-index="${item.index}"
      data-seconds="${item.from}"${orderAttr}
    >
      <button type="button" class="biliscript-reading-time" aria-label="跳转到 ${time}">${time}${READING_PLAY_ICON}</button>
      <span class="${SUBTITLE_TEXT_CLASS}">${textBodyHtml}</span>
      <span class="biliscript-line-actions">${reviewBadge}${editButton}${speakOriginal}</span>
    </div>
  `;
}

function insertReadingSubtitleRange(
  listEl: HTMLElement,
  items: ReadingSubtitleItem[],
  from: number,
  to: number,
  withHours: boolean
) {
  if (to <= from) {
    return;
  }
  const prevCount = listEl.children.length;
  let html = "";
  for (let i = from; i < to; i += 1) {
    const item = items[i];
    if (item) {
      html += buildReadingSubtitleItemHtml(item, withHours);
    }
  }
  listEl.insertAdjacentHTML("beforeend", html);
  const newCount = listEl.children.length;
  for (let i = prevCount; i < newCount; i += 1) {
    const child = listEl.children[i] as HTMLElement;
    if (!child?.classList?.contains(SUBTITLE_ITEM_CLASS)) {
      continue;
    }
    const indexStr = child.dataset?.subtitleIndex ?? child.dataset?.index;
    if (indexStr !== undefined) {
      registerSubtitleItem(listEl, Number(indexStr), child);
    }
  }
  if (listEl.children.length >= SUBTITLE_SCROLL_EXIT_LITE_THRESHOLD) {
    syncSubtitleScrollExitLiteState(listEl, listEl.children.length);
  }
}

type ReadingSubtitleBatchHook = (fromIndex: number, toIndex: number) => void;

let batchAppendedHook: ReadingSubtitleBatchHook | null = null;

export function setReadingSubtitleBatchHook(hook: ReadingSubtitleBatchHook | null): void {
  batchAppendedHook = typeof hook === "function" ? hook : null;
}

function notifyReadingSubtitleBatchAppended(fromIndex: number, toIndex: number): void {
  if (toIndex <= fromIndex || !batchAppendedHook) {
    return;
  }
  try {
    batchAppendedHook(fromIndex, toIndex);
  } catch {
  }
}

export function cancelReadingSubtitleAppend() {
  if (subtitleAppendRaf) {
    subtitleAppendRaf.cancel();
    subtitleAppendRaf = null;
  }
  if (calibrationRaf) {
    calibrationRaf.cancel();
    calibrationRaf = null;
  }
  subtitleAppendTask = null;
}

function scheduleReadingSubtitleAppend() {
  if (subtitleAppendRaf) {
    return;
  }
  let fired = false;
  const handle = scheduleMigratingFrame(
    () => {
      fired = true;
      appendReadingSubtitleBatch();
    },
    subtitleAppendTask?.listEl ? { targetNode: subtitleAppendTask.listEl } : {}
  );
  if (!fired) {
    subtitleAppendRaf = handle;
  }
}

function appendReadingSubtitleBatch() {
  subtitleAppendRaf = null;
  const task = subtitleAppendTask;
  if (!task) {
    return;
  }
  if (!task.listEl?.isConnected) {
    subtitleAppendTask = null;
    return;
  }
  const end = Math.min(task.items.length, task.cursor + TRANSCRIPT_APPEND_BATCH);
  const batchFrom = task.cursor;
  insertReadingSubtitleRange(task.listEl, task.items, task.cursor, end, task.withHours);
  task.cursor = end;
  notifyReadingSubtitleBatchAppended(batchFrom, end);
  if (task.cursor < task.items.length) {
    scheduleReadingSubtitleAppend();
  } else {
    subtitleAppendTask = null;
  }
}

const SUBTITLE_SYNC_FLUSH_LIMIT = 200;

export function ensureReadingSubtitleRenderedUpTo(targetIndex: number) {
  const task = subtitleAppendTask;
  if (!task) {
    return true;
  }
  if (!task.listEl?.isConnected) {
    subtitleAppendTask = null;
    return true;
  }
  if (targetIndex < task.cursor) {
    return true;
  }
  const end = Math.min(task.items.length, targetIndex + 1);
  const flushEnd = Math.min(end, task.cursor + SUBTITLE_SYNC_FLUSH_LIMIT);
  const flushFrom = task.cursor;
  insertReadingSubtitleRange(task.listEl, task.items, task.cursor, flushEnd, task.withHours);
  task.cursor = flushEnd;
  notifyReadingSubtitleBatchAppended(flushFrom, flushEnd);
  if (task.cursor >= task.items.length) {
    subtitleAppendTask = null;
    return true;
  }
  scheduleReadingSubtitleAppend();
  return task.cursor > targetIndex;
}

export function startReadingSubtitleAppendTask(task: SubtitleAppendTask) {
  subtitleAppendTask = task;
  scheduleReadingSubtitleAppend();
}

const ITEM_ESTIMATE_VAR = "--biliscript-reader-item-estimate";

export interface CalibrateReadingSubtitleEstimateOptions {
  onBeforeScrollAdjust?: () => void;
}

export function findFirstVisibleChildIndex(children: HTMLCollection, listTop: number): number {
  const len = children.length;
  if (len <= 40) {
    return 0;
  }
  let lo = 0;
  let hi = len - 1;
  let first = len;
  while (lo <= hi) {
    const mid = (lo + hi) >>> 1;
    const child = children[mid];
    if (!child) {
      break;
    }
    const rect = child.getBoundingClientRect();
    if (rect.bottom > listTop) {
      first = mid;
      hi = mid - 1;
    } else {
      lo = mid + 1;
    }
  }
  return Math.max(0, first - 2);
}

function scheduleCalibration(
  listEl: HTMLElement,
  options?: CalibrateReadingSubtitleEstimateOptions
): void {
  if (calibrationRaf) {
    calibrationRaf.cancel();
    calibrationRaf = null;
  }
  let fired = false;
  const handle = scheduleMigratingFrame(
    () => {
      fired = true;
      calibrationRaf = null;
      if (!listEl.isConnected) {
        return;
      }
      const listRect = listEl.getBoundingClientRect();
      if (!(listRect.height > 0)) {
        return;
      }
      const children = listEl.children;
      const startIndex = findFirstVisibleChildIndex(children, listRect.top);
      let total = 0;
      let count = 0;
      let anchor: HTMLElement | null = null;
      let anchorOffsetTop = 0;
      for (let i = startIndex; i < children.length; i += 1) {
        const child = children[i] as HTMLElement;
        const rect = child.getBoundingClientRect();
        if (rect.bottom <= listRect.top) {
          continue;
        }
        if (rect.top >= listRect.bottom) {
          break;
        }
        if (!anchor || child.classList.contains("is-active")) {
          anchor = child;
          anchorOffsetTop = rect.top - listRect.top;
        }
        total += rect.height;
        count += 1;
      }
      if (count < 3) {
        return;
      }
      const nextEstimate = `${Math.round(total / count)}px`;
      if (listEl.style.getPropertyValue(ITEM_ESTIMATE_VAR) === nextEstimate) {
        return;
      }
      listEl.style.setProperty(ITEM_ESTIMATE_VAR, nextEstimate);
      if (anchor && listEl.scrollHeight > listEl.clientHeight + 1) {
        const afterListRect = listEl.getBoundingClientRect();
        const afterAnchorRect = anchor.getBoundingClientRect();
        if (afterListRect.height > 0 && afterAnchorRect.height > 0) {
          const delta = afterAnchorRect.top - afterListRect.top - anchorOffsetTop;
          if (Math.abs(delta) >= 1) {
            const maxScrollTop = Math.max(0, listEl.scrollHeight - listEl.clientHeight);
            const targetScrollTop = Math.min(
              maxScrollTop,
              Math.max(0, Math.round(listEl.scrollTop + delta))
            );
            if (Math.abs(targetScrollTop - listEl.scrollTop) >= 1) {
              options?.onBeforeScrollAdjust?.();
              listEl.scrollTop = targetScrollTop;
            }
          }
        }
      }
    },
    { targetNode: listEl }
  );
  if (!fired) {
    calibrationRaf = handle;
  }
}

export function calibrateReadingSubtitleItemEstimate(
  listEl: HTMLElement,
  options?: CalibrateReadingSubtitleEstimateOptions
) {
  scheduleCalibration(listEl, options);
}

export { SUBTITLE_FIRST_BATCH };
