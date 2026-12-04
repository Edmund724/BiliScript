import { state, type NoSubtitleReason } from "../core/state.js";
import { getSiteCapabilities } from "../shared/site.js";
import { activeById } from "../shared/active-host.js";
import { requireActiveById } from "../shared/cross-doc.js";
import {
  getReadingSubtitleItems,
  getReadingSubtitlePlaceholderText,
  getRenderableReadingSubtitleItems,
  type ReadingSubtitleItem
} from "../subtitle/core.js";
import { escapeHtml } from "../shared/string-utils.js";
import { getAsrFailureNotice, requiresAsrSetup } from "../core/asr-failure-notice.js";
import {
  getActiveAsrPreviewSession,
  getRenderableSubtitleItems,
  isReaderTranscribing
} from "../core/reader-transcribing.js";
import {
  buildTranscribeStage1SkeletonHtml,
  buildTranscribeStage2CompactSlotHtml,
  buildTranscribeStage2TimelineEntries
} from "./transcribe-skeleton.js";
import { shouldShowHoursInNote } from "../notes/section-lines.js";
import {
  SUBTITLE_FIRST_BATCH,
  buildReadingSubtitleItemHtml,
  calibrateReadingSubtitleItemEstimate,
  cancelReadingSubtitleAppend,
  findFirstVisibleChildIndex,
  startReadingSubtitleAppendTask
} from "./batched-render.js";
import {
  SUBTITLE_ITEM_CLASS,
  clearSubtitleItemIndex,
  findSubtitleItem,
  indexSubtitleItems
} from "./subtitle-item-dom.js";
import { applyReadingViewPresentation } from "./presentation.js";
import { ids } from "./state.js";
import { subtitleScrollFollow } from "./subtitle-scroll-follow.js";
import { projectReaderSettingsMode } from "./settings-mode.js";
import {
  applySubtitleHighlightsToList,
  refreshSubtitleHighlightsFromStore
} from "./subtitle-highlights-ui.js";
import {
  findLiteralMatches,
  TRANSCRIBING_SEARCH_EMPTY_CLASS,
  TRANSCRIBING_SEARCH_EMPTY_TEXT
} from "./subtitle-search.js";

export interface ReaderViewProjection {
  readonly id: string;
  project(): void;
}

interface ReadingMetaParts {
  authorLine: string;
  partLine: string;
}

function projectReadingMetaLine(): void {
  const metaNode = requireActiveById(ids.readingMeta);
  if (!metaNode) {
    return;
  }
  const { authorLine, partLine } = buildReadingMetaParts();
  if (!authorLine && !partLine) {
    metaNode.textContent = "";
    metaNode.hidden = true;
    return;
  }
  const doc = metaNode.ownerDocument;
  const fragment = doc.createDocumentFragment();
  if (authorLine) {
    const authorEl = doc.createElement("span");
    authorEl.className = "biliscript-reading-meta-author";
    authorEl.textContent = authorLine;
    fragment.appendChild(authorEl);
  }
  if (authorLine && partLine) {
    fragment.appendChild(doc.createTextNode("\n"));
  }
  if (partLine) {
    const partEl = doc.createElement("span");
    partEl.className = "biliscript-reading-meta-part";
    partEl.textContent = partLine;
    fragment.appendChild(partEl);
  }
  metaNode.replaceChildren(fragment);
  metaNode.hidden = false;
}

function buildReadingMetaParts(): ReadingMetaParts {
  const authorLine = state.clip.author
    ? `${state.clip.site === "youtube" ? "作者" : "UP主"}：${state.clip.author}`
    : "";
  let partLine = "";
  if (Number(state.clip.pageCount) > 1) {
    const page = `P${Number(state.clip.pageIndex) > 0 ? Number(state.clip.pageIndex) : 1}`;
    const pageTitle = String(state.clip.pageTitle || "").trim();
    partLine = pageTitle ? `${page}：${pageTitle}` : page;
  }
  return { authorLine, partLine };
}

function canOfferManualAsrTrigger(reason: NoSubtitleReason): boolean {
  if (!getSiteCapabilities(state.clip.site).supportsAsr || isReaderTranscribing()) {
    return false;
  }
  return (
    reason === "youtube-no-subtitles" ||
    reason === "youtube-captions-unavailable" ||
    reason === "asr-disabled"
  );
}

const SUBTITLE_ANCHOR_LOOKAHEAD = 20;

type SubtitleScrollAnchorTarget =
  | { kind: "item"; seconds: number }
  | { kind: "skeleton"; chunkIndex: number | null; seconds: number | null };

interface SubtitleScrollAnchor {
  mode: "auto" | "manual";
  target: SubtitleScrollAnchorTarget;
  offsetTop: number;
  center: boolean;
  wasActiveItem: boolean;
}

function parseAnchorTargetFromElement(
  node: HTMLElement,
  allowSkeleton: boolean
): SubtitleScrollAnchorTarget | null {
  if (node.classList.contains(SUBTITLE_ITEM_CLASS)) {
    const seconds = Number(node.dataset.seconds);
    return Number.isFinite(seconds) ? { kind: "item", seconds } : null;
  }
  if (allowSkeleton && node.dataset.skeletonStage === "2") {
    const rawChunkIndex = node.dataset.skeletonChunkIndex;
    const parsedChunk = rawChunkIndex !== undefined ? Number(rawChunkIndex) : Number.NaN;
    const chunkIndex = Number.isInteger(parsedChunk) && parsedChunk >= 0 ? parsedChunk : null;
    const rawSeconds = node.dataset.seconds;
    const parsedSeconds = rawSeconds !== undefined ? Number(rawSeconds) : Number.NaN;
    const seconds = Number.isFinite(parsedSeconds) ? parsedSeconds : null;
    if (chunkIndex !== null || seconds !== null) {
      return { kind: "skeleton", chunkIndex, seconds };
    }
  }
  return null;
}

function captureVisibleItemAnchor(
  listEl: HTMLElement,
  mode: "auto" | "manual",
  allowSkeleton = false
): SubtitleScrollAnchor | null {
  const listRect = listEl.getBoundingClientRect();
  if (!(listRect.height > 0)) {
    return null;
  }
  const children = listEl.children;
  const start = findFirstVisibleChildIndex(children, listRect.top);
  let fallback: { target: SubtitleScrollAnchorTarget; rect: DOMRect } | null = null;
  let picked: { target: SubtitleScrollAnchorTarget; rect: DOMRect } | null = null;
  for (let i = start; i < children.length; i += 1) {
    const child = children[i] as HTMLElement;
    const target = parseAnchorTargetFromElement(child, allowSkeleton);
    if (!target) {
      continue;
    }
    const rect = child.getBoundingClientRect();
    if (rect.bottom <= listRect.top) {
      continue;
    }
    if (rect.top >= listRect.bottom) {
      break;
    }
    if (rect.top >= listRect.top) {
      picked = { target, rect };
      break;
    }
    fallback ??= { target, rect };
  }
  const visible = picked ?? fallback;
  if (!visible) {
    return null;
  }
  return {
    mode,
    target: visible.target,
    offsetTop: visible.rect.top - listRect.top,
    center: false,
    wasActiveItem: false
  };
}

function captureSubtitleScrollAnchor(
  listEl: HTMLElement,
  isStage2Preview = false
): SubtitleScrollAnchor | null {
  const hasRenderedItems =
    listEl.children.length > 0 &&
    Boolean(listEl.firstElementChild?.classList.contains(SUBTITLE_ITEM_CLASS));
  const hasStage2Nodes =
    listEl.children.length > 0 &&
    Boolean(listEl.querySelector(`.${SUBTITLE_ITEM_CLASS}, [data-skeleton-stage="2"]`));
  const isManual = subtitleScrollFollow.isManualPaused();

  if (isManual) {
    return hasStage2Nodes ? captureVisibleItemAnchor(listEl, "manual", true) : null;
  }

  if (isStage2Preview) {
    const activeNode = listEl.querySelector<HTMLElement>(`.${SUBTITLE_ITEM_CLASS}.is-active`);
    if (activeNode) {
      const listRect = listEl.getBoundingClientRect();
      const activeRect = activeNode.getBoundingClientRect();
      const seconds = Number(activeNode.dataset.seconds);
      if (listRect.height > 0 && activeRect.height > 0 && Number.isFinite(seconds)) {
        return {
          mode: "auto",
          target: { kind: "item", seconds },
          offsetTop: activeRect.top - listRect.top,
          center: false,
          wasActiveItem: true
        };
      }
    }
    return hasStage2Nodes ? captureVisibleItemAnchor(listEl, "auto", true) : null;
  }

  const video = state.reader.readingVideoEl;
  const currentTime = video ? Number(video.currentTime) : Number.NaN;
  if (Number.isFinite(currentTime) && currentTime > 0) {
    return {
      mode: "auto",
      target: { kind: "item", seconds: currentTime },
      offsetTop: 0,
      center: true,
      wasActiveItem: false
    };
  }
  return hasRenderedItems && listEl.scrollTop > 0 ? captureVisibleItemAnchor(listEl, "auto") : null;
}

function findClosestSubtitleArrayPos(items: ReadingSubtitleItem[], seconds: number): number {
  const len = items.length;
  if (len === 0) {
    return -1;
  }
  let lo = 0;
  let hi = len - 1;
  let best = 0;
  while (lo <= hi) {
    const mid = (lo + hi) >>> 1;
    const midItem = items[mid];
    if (!midItem) {
      break;
    }
    if (midItem.from <= seconds) {
      best = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  return best;
}

function findNearestSubtitleItem(
  items: ReadingSubtitleItem[],
  seconds: number,
  preferAtOrAfter = false
): ReadingSubtitleItem | null {
  if (items.length === 0) {
    return null;
  }
  if (preferAtOrAfter) {
    for (const item of items) {
      if (item.from >= seconds - 0.5) {
        return item;
      }
    }
  }
  const pos = findClosestSubtitleArrayPos(items, seconds);
  const current = pos >= 0 ? items[pos] : undefined;
  if (!current) {
    return items[0] ?? null;
  }
  const next = items[pos + 1];
  if (next && Math.abs(next.from - seconds) < Math.abs(current.from - seconds)) {
    return next;
  }
  return current;
}

function applyScrollAnchorPosition(
  listEl: HTMLElement,
  anchorNode: HTMLElement,
  anchor: SubtitleScrollAnchor
): void {
  const listRect = listEl.getBoundingClientRect();
  const itemRect = anchorNode.getBoundingClientRect();
  if (!(listRect.height > 0) || !(itemRect.height > 0)) {
    return;
  }
  if (listEl.scrollHeight <= listEl.clientHeight + 8) {
    return;
  }
  const desiredOffset = anchor.center
    ? Math.max(0, (listRect.height - itemRect.height) / 2)
    : anchor.offsetTop;
  const maxScrollTop = Math.max(0, listEl.scrollHeight - listEl.clientHeight);
  const targetTop = Math.min(
    maxScrollTop,
    Math.max(0, Math.round(listEl.scrollTop + (itemRect.top - listRect.top) - desiredOffset))
  );
  listEl.scrollTop = targetTop;
}

function restoreSubtitleScrollAnchor(
  listEl: HTMLElement,
  anchor: SubtitleScrollAnchor,
  anchorItem: ReadingSubtitleItem
): void {
  const anchorNode = findSubtitleItem(listEl, anchorItem.index);
  if (!anchorNode) {
    return;
  }
  applyScrollAnchorPosition(listEl, anchorNode, anchor);
}

function restoreStage2ScrollAnchor(
  listEl: HTMLElement,
  anchor: SubtitleScrollAnchor,
  previewItems: ReadingSubtitleItem[]
): void {
  let anchorNode: HTMLElement | null = null;
  let resolvedSubtitleIndex: number | null = null;

  if (anchor.target.kind === "item") {
    const matched = findNearestSubtitleItem(previewItems, anchor.target.seconds);
    if (matched) {
      anchorNode = findSubtitleItem(listEl, matched.index);
      resolvedSubtitleIndex = matched.index;
    }
  } else {
    if (anchor.target.chunkIndex !== null) {
      anchorNode = listEl.querySelector<HTMLElement>(
        `[data-skeleton-stage="2"][data-skeleton-chunk-index="${anchor.target.chunkIndex}"]`
      );
    }
    if (!anchorNode && anchor.target.seconds !== null) {
      const matched = findNearestSubtitleItem(previewItems, anchor.target.seconds, true);
      if (matched) {
        anchorNode = findSubtitleItem(listEl, matched.index);
        resolvedSubtitleIndex = matched.index;
      } else {
        anchorNode = listEl.querySelector<HTMLElement>(
          `[data-skeleton-stage="2"][data-seconds="${anchor.target.seconds}"]`
        );
      }
    }
  }

  if (!anchorNode) {
    return;
  }
  applyScrollAnchorPosition(listEl, anchorNode, anchor);
  if (anchor.wasActiveItem && resolvedSubtitleIndex !== null) {
    anchorNode.classList.add("is-active");
    state.reader.setActiveSubtitleIndex(resolvedSubtitleIndex);
  }
}

export { getActiveAsrPreviewSession, getRenderableSubtitleItems };

export function projectReadingSubtitleList(): void {
  cancelReadingSubtitleAppend();
  const body = Array.isArray(state.clip.subtitleBody) ? state.clip.subtitleBody : [];
  const subtitleItems = getReadingSubtitleItems();
  const previewSession = getActiveAsrPreviewSession();
  const renderableBody = getRenderableSubtitleItems();
  const withHours = shouldShowHoursInNote(state.clip, [...renderableBody]);

  const subtitleList = requireActiveById(ids.readingSubtitleList);
  const isStage2Preview =
    subtitleItems.length === 0 &&
    isReaderTranscribing() &&
    Boolean(previewSession && previewSession.completedChunkIndices.length > 0);
  const scrollAnchor =
    subtitleItems.length > 0 || isStage2Preview
      ? captureSubtitleScrollAnchor(subtitleList, isStage2Preview)
      : null;
  subtitleScrollFollow.guardLayoutReset();
  clearSubtitleItemIndex(subtitleList);
  delete subtitleList.dataset.transcribeSearchActive;
  delete subtitleList.dataset.transcribeListActive;
  if (subtitleItems.length === 0) {
    if (isReaderTranscribing()) {
      subtitleList.dataset.transcribeListActive = "true";
      const searchQuery = String(activeById(ids.readingSearchInput, "input")?.value || "").trim();
      if (searchQuery) {
        subtitleList.dataset.transcribeSearchActive = "true";
        const renderableItems = getRenderableReadingSubtitleItems();
        let matchedHtml = "";
        for (const item of renderableItems) {
          if (findLiteralMatches(item.content, searchQuery).length > 0) {
            matchedHtml += buildReadingSubtitleItemHtml(item, withHours);
          }
        }
        if (matchedHtml) {
          subtitleList.innerHTML = matchedHtml;
          indexSubtitleItems(subtitleList, subtitleList.children);
        } else {
          subtitleList.innerHTML = `<div class="${TRANSCRIBING_SEARCH_EMPTY_CLASS}" data-search-empty-state="transcribing" role="status" aria-live="polite">${escapeHtml(
            TRANSCRIBING_SEARCH_EMPTY_TEXT
          )}</div>`;
        }
        subtitleScrollFollow.guardLayoutReset();
        return;
      }
      if (previewSession && previewSession.completedChunkIndices.length > 0) {
        const videoDuration = Number(state.clip.videoDuration) || 0;
        const entries = buildTranscribeStage2TimelineEntries(previewSession, videoDuration);
        const stage2Items: ReadingSubtitleItem[] = [];
        let stage2Html = "";
        let gapRowIndex = 0;
        for (const entry of entries) {
          if (entry.kind === "island") {
            for (let idx = entry.island.itemStartOffset; idx < entry.island.itemEndOffset; idx += 1) {
              const raw = previewSession.segmentedPreviewItems[idx];
              const content = String(raw?.content || "").trim();
              if (!content) {
                continue;
              }
              const item: ReadingSubtitleItem = {
                index: idx,
                from: Number(raw?.from || 0) || 0,
                to: Number(raw?.to || 0) || 0,
                content
              };
              stage2Items.push(item);
              stage2Html += buildReadingSubtitleItemHtml(item, withHours);
            }
          } else {
            stage2Html += buildTranscribeStage2CompactSlotHtml({
              chunkIndex: entry.chunkIndex,
              startSec: entry.startSec,
              withHours,
              rowIndex: gapRowIndex
            });
            gapRowIndex += 1;
          }
        }
        subtitleList.innerHTML = stage2Html;
        indexSubtitleItems(subtitleList, subtitleList.children);
        if (scrollAnchor) {
          restoreStage2ScrollAnchor(subtitleList, scrollAnchor, stage2Items);
        }
        subtitleScrollFollow.guardLayoutReset();
        return;
      }
      subtitleList.innerHTML = buildTranscribeStage1SkeletonHtml({
        videoDuration: Number(state.clip.videoDuration) || 0,
        withHours
      });
      return;
    }
    const isEmpty = state.clip.subtitleFetchState === "empty";
    const isError = state.clip.subtitleFetchState === "error";
    const detailHtml =
      isEmpty && state.clip.noSubtitleDetail
        ? `<div class="biliscript-reading-empty-detail">${escapeHtml(state.clip.noSubtitleDetail)}</div>`
        : "";
    const manualAsrAction =
      isEmpty && canOfferManualAsrTrigger(state.clip.noSubtitleReason)
        ? `<button type="button" class="biliscript-reading-mini-btn is-primary" data-subtitle-action="manual-asr">使用语音转写</button>`
        : "";
    const setupAction =
      isEmpty && requiresAsrSetup(state.clip.noSubtitleReason)
        ? `<button type="button" class="biliscript-reading-mini-btn${manualAsrAction ? "" : " is-primary"}" data-subtitle-action="asr-setup">前往设置</button>`
        : "";
    const retryAction =
      isError || (isEmpty && getAsrFailureNotice(state.clip.noSubtitleReason)?.remedy === "retry-later")
        ? `<button type="button" class="biliscript-reading-mini-btn" data-subtitle-action="retry-fetch">重新抓取</button>`
        : "";
    const actionsHtml = `${manualAsrAction}${setupAction}${retryAction}`;
    const actionsWrap = actionsHtml
      ? `<div class="biliscript-reading-empty-actions">${actionsHtml}</div>`
      : "";
    subtitleList.innerHTML = `<div class="biliscript-reading-empty">${escapeHtml(
      getReadingSubtitlePlaceholderText()
    )}${detailHtml}${actionsWrap}</div>`;
  } else {
    const anchorSeconds = scrollAnchor ? scrollAnchor.target.seconds : null;
    const anchorPos =
      anchorSeconds !== null ? findClosestSubtitleArrayPos(subtitleItems, anchorSeconds) : -1;
    const minFirstBatch =
      anchorPos >= SUBTITLE_FIRST_BATCH
        ? anchorPos + SUBTITLE_ANCHOR_LOOKAHEAD
        : SUBTITLE_FIRST_BATCH;
    const firstEnd = Math.min(subtitleItems.length, minFirstBatch);
    let firstHtml = "";
    for (let i = 0; i < firstEnd; i += 1) {
      const item = subtitleItems[i];
      if (item) {
        firstHtml += buildReadingSubtitleItemHtml(item, withHours);
      }
    }
    subtitleList.innerHTML = firstHtml;
    indexSubtitleItems(subtitleList, subtitleList.children);
    applySubtitleHighlightsToList(subtitleList);
    void refreshSubtitleHighlightsFromStore();
    const anchorItem = anchorPos >= 0 && anchorPos < firstEnd ? subtitleItems[anchorPos] : undefined;
    if (scrollAnchor && anchorItem) {
      restoreSubtitleScrollAnchor(subtitleList, scrollAnchor, anchorItem);
    }
    subtitleScrollFollow.guardLayoutReset();
    calibrateReadingSubtitleItemEstimate(subtitleList, {
      onBeforeScrollAdjust: () => subtitleScrollFollow.guardLayoutReset()
    });
    if (firstEnd < subtitleItems.length) {
      startReadingSubtitleAppendTask({
        listEl: subtitleList,
        items: subtitleItems,
        cursor: firstEnd,
        withHours
      });
    }
  }
}

export function renderReaderPanels() {
  projectReaderSettingsMode();
  if (state.reader.readingSettingsExpanded) {
    void (async () => {
      const mod = await import("../ui/settings-panel.js").catch(() => null);
      mod?.renderReaderSettingsPanel();
    })();
  }
}

const BASE_PROJECTIONS: readonly ReaderViewProjection[] = [
  { id: "meta-line", project: projectReadingMetaLine },
  { id: "subtitle-list", project: projectReadingSubtitleList },
  { id: "reader-panels", project: renderReaderPanels },
  { id: "presentation", project: applyReadingViewPresentation }
];

export function createViewRender(options: {
  sessionProjections: readonly ReaderViewProjection[];
}): { projections: readonly ReaderViewProjection[]; render(): void } {
  const projections: ReaderViewProjection[] = [...BASE_PROJECTIONS, ...options.sessionProjections];
  function render(): void {
    for (const { project } of projections) {
      project();
    }
    state.reader.setActiveSubtitleIndex(-1);
    state.reader.setActiveChapterIndex(-1);
  }
  return { projections, render };
}
