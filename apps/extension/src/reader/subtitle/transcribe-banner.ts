import { ASR_PROVIDERS_STORAGE } from "../../asr/asr-provider-store.js";
import {
  resolveActiveAsrRuntimeState,
  type ActiveAsrRuntimeState,
  type ResolveActiveAsrRuntimeDeps
} from "../../asr/asr-setup.js";
import { decideChunks, resolveChunkPlan, type AudioChunkPlanInput } from "@biliscript/core/asr/chunker";
import {
  SILICONFLOW_PRE_BILLING_NOTICE_TEXT,
  shouldShowSiliconFlowPreBillingNotice
} from "@biliscript/core/asr/siliconflow-billing-guard";
import { canOfferManualAsrReason, getAsrFailureNotice, requiresAsrSetup } from "@biliscript/core/settings/asr-failure-notice";
import { VAD_TIMESTAMP_HINT_LABEL } from "@biliscript/core/settings/presets";
import type { Settings } from "@biliscript/core/settings/defaults";
import { getSettings } from "../../core/runtime.js";
import { renderLocalTrackControls } from "../../ocr/controls.js";
import { canUseLocalTracks } from "../../ocr/task.js";
import {
  getActiveAsrPreviewSession,
  getRenderableSubtitleItems,
  isReaderTranscribing
} from "@biliscript/reader/state/transcribing";
import {
  state,
  type NoSubtitleReason,
  type ReaderAsrPreviewIsland,
  type ReaderAsrPreviewSession
} from "@biliscript/reader/state/page-state";
import { shouldShowHoursInNote } from "@biliscript/core/notes/section-lines";
import { activeById } from "@biliscript/reader/shared/active-host";
import { formatClock } from "@biliscript/core/shared/clock-text";
import {
  isElementNode,
  isHtmlElement,
  requireActiveById,
  resolveCreationDocument,
  scheduleMigratingFrame,
  type MigratingFrameHandle
} from "@biliscript/reader/shared/cross-doc";
import { getSiteCapabilities } from "@biliscript/reader/shared/site";
import { escapeHtml } from "@biliscript/core/shared/string-utils";
import { getSubtitleStatusPhase, subscribeSubtitleStatusPhase } from "@biliscript/core/shared/subtitle-status-bus";
import { watchStorageKeys } from "../../shared/watch-storage-keys.js";
import {
  animateBannerTextCrossFade,
  collapseBanner,
  expandBanner,
  isBannerVisuallyOpen
} from "@biliscript/reader/ui/banner-motion";
import {
  getReadingSubtitleItems,
  getReadingSubtitlePlaceholderText,
  getRenderableReadingSubtitleItems,
  type ReadingSubtitleItem
} from "../../subtitle/core.js";
import {
  SUBTITLE_FIRST_BATCH,
  buildReadingSubtitleItemHtml,
  calibrateReadingSubtitleItemEstimate,
  cancelReadingSubtitleAppend,
  findFirstVisibleChildIndex,
  startReadingSubtitleAppendTask,
  syncSubtitleScrollExitLiteState
} from "@biliscript/reader/views/batched-render";
import { beginReaderAsrSetupFlow } from "../setup-resume.js";
import { bindOfflineAsrBannerBus, syncOfflineAsrBanner } from "./offline-asr-banner.js";
import { persistSiliconFlowPreBillingDismissed } from "./siliconflow-billing-ui.js";
import { ids } from "@biliscript/reader/shared/dom-ids";
import {
  applySubtitleHighlightsToList,
  refreshSubtitleHighlightsFromStore
} from "./highlights-ui.js";
import {
  SUBTITLE_ITEM_CLASS,
  clearSubtitleItemIndex,
  findSubtitleItem,
  indexSubtitleItems,
  registerSubtitleItem,
  unregisterSubtitleItem
} from "@biliscript/reader/views/subtitle-item-dom";
import { syncScrollTopRecedeState } from "@biliscript/reader/ui/spring-motion";
import { subtitleScrollFollow } from "./scroll-follow.js";
import {
  compileSubtitleQuery,
  TRANSCRIBING_SEARCH_EMPTY_CLASS,
  TRANSCRIBING_SEARCH_EMPTY_TEXT
} from "./search.js";

export { isReaderTranscribing };

export const READING_ASR_BILLING_WARNING_ID = "biliscript-reading-asr-billing-warning";

export interface TranscribeBannerCopy {
  title: string;
}

const DEFAULT_TRANSCRIBE_BANNER_COPY: TranscribeBannerCopy = {
  title: "当前视频无字幕，正在进行语音转写…"
};

export const TRANSCRIBE_BANNER_COPY: {
  readonly "asr-transcribing": TranscribeBannerCopy;
  readonly [phase: string]: TranscribeBannerCopy | undefined;
} = {
  "asr-transcribing": DEFAULT_TRANSCRIBE_BANNER_COPY
};

export type SubtitleSurfaceMode =
  | "regular"
  | "empty"
  | "transcribe-stage1"
  | "transcribe-stage2"
  | "transcribe-search";

const surfaceModes = new WeakMap<HTMLElement, SubtitleSurfaceMode>();
const stage2RenderedRows = new WeakMap<HTMLElement, Stage2RowSpec[]>();
let stage2AnchorStabilizeRaf: MigratingFrameHandle | null = null;

function cancelStage2AnchorStabilization(): void {
  if (stage2AnchorStabilizeRaf) {
    stage2AnchorStabilizeRaf.cancel();
    stage2AnchorStabilizeRaf = null;
  }
}

const TRANSCRIBE_SKELETON_CLASS = "biliscript-reading-skeleton";
const TRANSCRIBE_SKELETON_ROW_CLASS = "biliscript-reading-skeleton-row";
const TRANSCRIBE_SKELETON_TIME_CLASS = "biliscript-reading-skeleton-time";
const TRANSCRIBE_SKELETON_LINES_CLASS = "biliscript-reading-skeleton-lines";
const TRANSCRIBE_SKELETON_BAR_CLASS = "biliscript-reading-skeleton-bar";
const TRANSCRIBE_SKELETON_TIMELESS_CLASS = "is-timeless";
const TRANSCRIBE_SKELETON_COMPACT_CLASS = "is-compact";

const STAGE2_MAX_TAIL_SLOTS = 12;
const STAGE2_TIMELESS_TAIL_SLOTS = 6;
const SUBTITLE_ANCHOR_LOOKAHEAD = 20;

const STAGE1_DEFAULT_OFFSETS = [0, 6, 13, 21, 29, 38, 48] as const;
const STAGE1_TIMELESS_ROW_COUNT = 6;
const STAGE1_BAR_PATTERNS: readonly (readonly number[])[] = [
  [88, 62],
  [74],
  [92, 54],
  [80, 46],
  [68],
  [86, 60],
  [76, 48]
];
const STAGE2_COMPACT_BAR_WIDTHS = [76, 64, 84, 70, 58, 80] as const;

interface TranscribeProgressState {
  determinate: boolean;
  percent: number | null;
  text: string | null;
}

type Stage2TimelineEntry =
  | { kind: "island"; island: ReaderAsrPreviewIsland }
  | { kind: "gap"; chunkIndex: number | null; startSec: number | null };

type Stage2RowSpec =
  | { kind: "item"; item: ReadingSubtitleItem; key: string; sub: number }
  | { kind: "gap"; chunkIndex: number | null; startSec: number | null; key: string; sub: number };

type SubtitleScrollAnchorTarget =
  | { kind: "item"; seconds: number }
  | { kind: "skeleton"; chunkIndex: number | null; seconds: number | null };

interface SubtitleScrollAnchor {
  mode: "auto" | "manual";
  target: SubtitleScrollAnchorTarget;
  offsetTop: number;
  center: boolean;
  wasActiveItem: boolean;
  childIndex: number | null;
}

function isTranscribeSurfaceMode(mode: SubtitleSurfaceMode | undefined): boolean {
  return (
    mode === "transcribe-stage1" ||
    mode === "transcribe-stage2" ||
    mode === "transcribe-search"
  );
}

function bannerCopyForPhase(phase: string): TranscribeBannerCopy {
  return TRANSCRIBE_BANNER_COPY[phase] ?? DEFAULT_TRANSCRIBE_BANNER_COPY;
}

function buildStage1SkeletonTimestamps(videoDuration: number): number[] | null {
  if (!Number.isFinite(videoDuration) || videoDuration <= 0) {
    return null;
  }
  const maxSeconds = Math.floor(videoDuration);
  const lastDefault = STAGE1_DEFAULT_OFFSETS[STAGE1_DEFAULT_OFFSETS.length - 1] ?? 48;
  if (maxSeconds >= lastDefault) {
    return [...STAGE1_DEFAULT_OFFSETS];
  }
  const denominator = STAGE1_TIMELESS_ROW_COUNT - 1;
  return Array.from({ length: STAGE1_TIMELESS_ROW_COUNT }, (_, index) =>
    Math.min(maxSeconds, Math.round((index * maxSeconds) / denominator))
  );
}

function buildSkeletonBarsHtml(rowIndex: number): string {
  const widths = STAGE1_BAR_PATTERNS[rowIndex % STAGE1_BAR_PATTERNS.length] ?? [80];
  return widths
    .map((width) => `<span class="${TRANSCRIBE_SKELETON_BAR_CLASS}" style="width:${width}%"></span>`)
    .join("");
}

function buildTranscribeStage1SkeletonHtml(options: {
  videoDuration: number;
  withHours: boolean;
}): string {
  const timestamps = buildStage1SkeletonTimestamps(options.videoDuration);
  const hours = options.withHours ? "always" : "never";
  if (timestamps === null) {
    let rowsHtml = "";
    for (let i = 0; i < STAGE1_TIMELESS_ROW_COUNT; i += 1) {
      rowsHtml += `<div class="${TRANSCRIBE_SKELETON_ROW_CLASS}" aria-hidden="true"><div class="${TRANSCRIBE_SKELETON_LINES_CLASS}">${buildSkeletonBarsHtml(i)}</div></div>`;
    }
    return `<div class="${TRANSCRIBE_SKELETON_CLASS} ${TRANSCRIBE_SKELETON_TIMELESS_CLASS}" data-skeleton-stage="1" aria-hidden="true">${rowsHtml}</div>`;
  }
  const rowsHtml = timestamps
    .map(
      (seconds, index) =>
        `<div class="${TRANSCRIBE_SKELETON_ROW_CLASS}" aria-hidden="true"><span class="${TRANSCRIBE_SKELETON_TIME_CLASS}">${escapeHtml(
          formatClock(seconds, { hours })
        )}</span><div class="${TRANSCRIBE_SKELETON_LINES_CLASS}">${buildSkeletonBarsHtml(index)}</div></div>`
    )
    .join("");
  return `<div class="${TRANSCRIBE_SKELETON_CLASS}" data-skeleton-stage="1" aria-hidden="true">${rowsHtml}</div>`;
}

function estimateTotalChunksFromPlan(
  videoDuration: number,
  plan: AudioChunkPlanInput | null | undefined
): number {
  if (!Number.isFinite(videoDuration) || videoDuration <= 0) {
    return 0;
  }
  const resolved = resolveChunkPlan(plan);
  if (!(resolved.chunkSeconds > 0)) {
    return 0;
  }
  return decideChunks(videoDuration, resolved).length;
}

function resolveChunkStartSeconds(
  chunkIndex: number,
  session: ReaderAsrPreviewSession
): number | null {
  const known = session.knownChunks[chunkIndex];
  if (known && Number.isFinite(known.startSec)) {
    return Math.max(0, known.startSec);
  }
  if (chunkIndex === 0) {
    return 0;
  }
  const resolved = resolveChunkPlan(session.plan);
  if (!(resolved.chunkSeconds > 0)) {
    return null;
  }
  return resolved.firstChunkSeconds + (chunkIndex - 1) * resolved.chunkSeconds;
}

function computeTranscribeProgressState(
  session: ReaderAsrPreviewSession | null,
  videoDuration: number
): TranscribeProgressState {
  if (!session || session.completedChunkIndices.length === 0) {
    return { determinate: false, percent: null, text: null };
  }
  const completedCount = session.completedChunkIndices.length;
  const hasDuration = Number.isFinite(videoDuration) && videoDuration > 0;
  const percent = hasDuration
    ? Math.min(95, Math.max(0, Math.round((session.coveredDurationSec / videoDuration) * 100)))
    : null;

  if (session.slicingCompleted && session.totalChunks !== null && session.totalChunks > 0) {
    const exactTotal = Math.max(session.totalChunks, completedCount);
    return {
      determinate: hasDuration,
      percent,
      text: `已完成 ${completedCount} / ${exactTotal} 片`
    };
  }

  if (hasDuration) {
    const estimatedTotal = estimateTotalChunksFromPlan(videoDuration, session.plan);
    const clampedTotal = Math.max(estimatedTotal, session.maxKnownChunkIndex + 1, completedCount);
    return {
      determinate: true,
      percent,
      text: `已完成 ${completedCount} / 约 ${clampedTotal} 片`
    };
  }

  return {
    determinate: false,
    percent: null,
    text: `已转写 ${completedCount} 片…`
  };
}

function buildTranscribeStage2TimelineEntries(
  session: ReaderAsrPreviewSession,
  videoDuration: number
): Stage2TimelineEntry[] {
  const completedIndices = session.completedChunkIndices;
  if (completedIndices.length === 0) {
    return [];
  }

  const entries: Stage2TimelineEntry[] = [];
  const islandByStart = new Map<number, ReaderAsrPreviewIsland>();
  for (const island of session.islands) {
    islandByStart.set(island.startChunkIndex, island);
  }
  const completedSet = new Set<number>(completedIndices);
  const lastCompletedIndex = completedIndices[completedIndices.length - 1] ?? 0;

  let cursor = 0;
  while (cursor <= lastCompletedIndex) {
    const island = islandByStart.get(cursor);
    if (island) {
      entries.push({ kind: "island", island });
      cursor = island.endChunkIndex + 1;
      continue;
    }
    if (completedSet.has(cursor)) {
      cursor += 1;
      continue;
    }
    entries.push({
      kind: "gap",
      chunkIndex: cursor,
      startSec: resolveChunkStartSeconds(cursor, session)
    });
    cursor += 1;
  }

  const hasDuration = Number.isFinite(videoDuration) && videoDuration > 0;
  if (session.slicingCompleted && session.totalChunks !== null) {
    const remaining = Math.max(0, session.totalChunks - 1 - lastCompletedIndex);
    const count = Math.min(STAGE2_MAX_TAIL_SLOTS, remaining);
    for (let i = 1; i <= count; i += 1) {
      const idx = lastCompletedIndex + i;
      entries.push({
        kind: "gap",
        chunkIndex: idx,
        startSec: resolveChunkStartSeconds(idx, session)
      });
    }
    return entries;
  }

  if (hasDuration) {
    const estimatedTotal = estimateTotalChunksFromPlan(videoDuration, session.plan);
    const effectiveTotal = Math.max(estimatedTotal, session.maxKnownChunkIndex + 1, lastCompletedIndex + 1);
    const remaining = Math.max(0, effectiveTotal - 1 - lastCompletedIndex);
    const count = Math.min(STAGE2_MAX_TAIL_SLOTS, remaining);
    for (let i = 1; i <= count; i += 1) {
      const idx = lastCompletedIndex + i;
      entries.push({
        kind: "gap",
        chunkIndex: idx,
        startSec: resolveChunkStartSeconds(idx, session)
      });
    }
    return entries;
  }

  for (let i = 0; i < STAGE2_TIMELESS_TAIL_SLOTS; i += 1) {
    entries.push({
      kind: "gap",
      chunkIndex: null,
      startSec: null
    });
  }
  return entries;
}

function buildTranscribeStage2CompactSlotHtml(
  chunkIndex: number | null,
  startSec: number | null,
  withHours: boolean,
  barWidth: number
): string {
  const barHtml = `<span class="${TRANSCRIBE_SKELETON_BAR_CLASS}" style="width:${barWidth}%"></span>`;
  const chunkAttr = chunkIndex !== null ? ` data-skeleton-chunk-index="${chunkIndex}"` : "";
  if (startSec === null) {
    return `<div class="${TRANSCRIBE_SKELETON_ROW_CLASS} ${TRANSCRIBE_SKELETON_COMPACT_CLASS} ${TRANSCRIBE_SKELETON_TIMELESS_CLASS}" data-skeleton-stage="2"${chunkAttr} aria-hidden="true"><div class="${TRANSCRIBE_SKELETON_LINES_CLASS}">${barHtml}</div></div>`;
  }
  const hours = withHours ? "always" : "never";
  return `<div class="${TRANSCRIBE_SKELETON_ROW_CLASS} ${TRANSCRIBE_SKELETON_COMPACT_CLASS}" data-skeleton-stage="2"${chunkAttr} data-seconds="${startSec}" aria-hidden="true"><span class="${TRANSCRIBE_SKELETON_TIME_CLASS}">${escapeHtml(
    formatClock(startSec, { hours })
  )}</span><div class="${TRANSCRIBE_SKELETON_LINES_CLASS}">${barHtml}</div></div>`;
}

function buildStage2RowsAndItems(
  previewSession: ReaderAsrPreviewSession,
  videoDuration: number,
  withHours: boolean
): { rows: Stage2RowSpec[]; items: ReadingSubtitleItem[] } {
  const entries = buildTranscribeStage2TimelineEntries(previewSession, videoDuration);
  const items: ReadingSubtitleItem[] = [];
  const rows: Stage2RowSpec[] = [];
  const h = withHours ? "1" : "0";
  let gapRowIndex = 0;
  for (const entry of entries) {
    if (entry.kind === "island") {
      for (let idx = entry.island.itemStartOffset; idx < entry.island.itemEndOffset; idx += 1) {
        const raw = previewSession.segmentedPreviewItems[idx];
        const content = String(raw?.content || "").trim();
        if (!content) {
          continue;
        }
        const from = Number(raw?.from || 0) || 0;
        const item: ReadingSubtitleItem = {
          index: idx,
          from,
          to: Number(raw?.to || 0) || 0,
          content
        };
        items.push(item);
        rows.push({ kind: "item", item, key: `i|${h}|${from}|${content}`, sub: idx });
      }
    } else {
      const barWidth =
        STAGE2_COMPACT_BAR_WIDTHS[gapRowIndex % STAGE2_COMPACT_BAR_WIDTHS.length] ?? 72;
      rows.push({
        kind: "gap",
        chunkIndex: entry.chunkIndex,
        startSec: entry.startSec,
        key: `g|${h}|${entry.chunkIndex ?? ""}|${entry.startSec ?? ""}`,
        sub: barWidth
      });
      gapRowIndex += 1;
    }
  }
  return { rows, items };
}

function buildStage2RowHtml(row: Stage2RowSpec, withHours: boolean): string {
  return row.kind === "item"
    ? buildReadingSubtitleItemHtml(row.item, withHours)
    : buildTranscribeStage2CompactSlotHtml(row.chunkIndex, row.startSec, withHours, row.sub);
}

function canOfferManualAsrTrigger(reason: NoSubtitleReason): boolean {
  if (!getSiteCapabilities(state.clip.site).supportsAsr || isReaderTranscribing()) {
    return false;
  }
  return canOfferManualAsrReason(reason);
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
  let fallback: { target: SubtitleScrollAnchorTarget; rect: DOMRect; childIndex: number } | null = null;
  let picked: { target: SubtitleScrollAnchorTarget; rect: DOMRect; childIndex: number } | null = null;
  for (let i = start; i < children.length; i += 1) {
    const child = children[i];
    if (!isHtmlElement(child)) {
      continue;
    }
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
      picked = { target, rect, childIndex: i };
      break;
    }
    fallback ??= { target, rect, childIndex: i };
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
    wasActiveItem: false,
    childIndex: visible.childIndex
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
        const idx = Array.prototype.indexOf.call(listEl.children, activeNode);
        return {
          mode: "auto",
          target: { kind: "item", seconds },
          offsetTop: activeRect.top - listRect.top,
          center: false,
          wasActiveItem: true,
          childIndex: idx >= 0 ? idx : null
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
      wasActiveItem: false,
      childIndex: null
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

export function findNearestSubtitleItem(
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
  anchor: SubtitleScrollAnchor,
  onBeforeAdjust?: () => void
): number | null {
  const listRect = listEl.getBoundingClientRect();
  const itemRect = anchorNode.getBoundingClientRect();
  if (!(listRect.height > 0) || !(itemRect.height > 0)) {
    return null;
  }
  if (listEl.scrollHeight <= listEl.clientHeight + 8) {
    return null;
  }
  const desiredOffset = anchor.center
    ? Math.max(0, (listRect.height - itemRect.height) / 2)
    : anchor.offsetTop;
  const maxScrollTop = Math.max(0, listEl.scrollHeight - listEl.clientHeight);
  const targetTop = Math.min(
    maxScrollTop,
    Math.max(0, Math.round(listEl.scrollTop + (itemRect.top - listRect.top) - desiredOffset))
  );
  if (Math.abs(targetTop - listEl.scrollTop) >= 1) {
    onBeforeAdjust?.();
    listEl.scrollTop = targetTop;
  }
  return listEl.scrollTop;
}

function scheduleAnchorStabilization(
  listEl: HTMLElement,
  anchorNode: HTMLElement,
  anchor: SubtitleScrollAnchor,
  expectedScrollTop: number
): void {
  cancelStage2AnchorStabilization();
  let fired = false;
  const handle = scheduleMigratingFrame(
    () => {
      fired = true;
      stage2AnchorStabilizeRaf = null;
      if (!listEl.isConnected || !anchorNode.isConnected) {
        return;
      }
      if (Math.abs(listEl.scrollTop - expectedScrollTop) >= 1) {
        return;
      }
      applyScrollAnchorPosition(listEl, anchorNode, anchor, () =>
        subtitleScrollFollow.guardLayoutReset()
      );
    },
    { targetNode: listEl }
  );
  if (!fired) {
    stage2AnchorStabilizeRaf = handle;
  }
}

function restoreSubtitleScrollAnchor(
  listEl: HTMLElement,
  anchor: SubtitleScrollAnchor,
  anchorItem: ReadingSubtitleItem,
  stabilize = false
): void {
  const anchorNode = findSubtitleItem(listEl, anchorItem.index);
  if (!anchorNode) {
    return;
  }
  const appliedScrollTop = applyScrollAnchorPosition(listEl, anchorNode, anchor);
  if (stabilize && appliedScrollTop !== null) {
    scheduleAnchorStabilization(listEl, anchorNode, anchor, appliedScrollTop);
  }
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
  const appliedScrollTop = applyScrollAnchorPosition(listEl, anchorNode, anchor);
  if (appliedScrollTop !== null) {
    scheduleAnchorStabilization(listEl, anchorNode, anchor, appliedScrollTop);
  }
  if (anchor.wasActiveItem && resolvedSubtitleIndex !== null) {
    anchorNode.classList.add("is-active");
    state.reader.setActiveSubtitleIndex(resolvedSubtitleIndex);
  }
}

function isNumericProgressStep(prevText: string, nextText: string): boolean {
  if (!prevText || !nextText) {
    return false;
  }
  const normalize = (value: string) => value.replace(/\d+/g, "#");
  return normalize(prevText) === normalize(nextText);
}

function updateBannerElements(transcribing: boolean): boolean {
  const banner = activeById(ids.readingTranscribeBanner);
  if (!banner) {
    return false;
  }
  const wasOpen = isBannerVisuallyOpen(banner);
  const tabBody = activeById(ids.readingTabBodySubtitle);
  tabBody?.classList.toggle("is-transcribing", transcribing);
  const fillNode = banner.querySelector<HTMLElement>(".biliscript-reading-asr-fill");
  if (transcribing) {
    const copy = bannerCopyForPhase(getSubtitleStatusPhase());
    const titleNode = activeById(ids.readingTranscribeBannerTitle);
    if (titleNode && titleNode.textContent !== copy.title) {
      titleNode.textContent = copy.title;
      if (wasOpen) {
        animateBannerTextCrossFade(titleNode);
      }
    }
    const previewSession = getActiveAsrPreviewSession();
    const progress = computeTranscribeProgressState(
      previewSession,
      Number(state.clip.videoDuration) || 0
    );
    if (fillNode) {
      if (progress.determinate && progress.percent !== null) {
        fillNode.classList.add("is-determinate");
        fillNode.dataset.determinate = "true";
        const widthCss = `${progress.percent}%`;
        if (fillNode.style.width !== widthCss) {
          fillNode.style.width = widthCss;
        }
      } else {
        fillNode.classList.remove("is-determinate");
        delete fillNode.dataset.determinate;
        if (fillNode.style.width !== "") {
          fillNode.style.width = "";
        }
      }
    }
    const progressNode = activeById(ids.readingTranscribeProgress);
    const statusText = String(state.ui.statusText || "").trim();
    const hasVadHint = statusText.includes(VAD_TIMESTAMP_HINT_LABEL);
    const text = progress.text
      ? hasVadHint && !progress.text.includes(VAD_TIMESTAMP_HINT_LABEL)
        ? `${progress.text} · ${VAD_TIMESTAMP_HINT_LABEL}`
        : progress.text
      : statusText || "正在转写…";
    if (progressNode && progressNode.textContent !== text) {
      const prevText = progressNode.textContent || "";
      progressNode.textContent = text;
      if (wasOpen && !isNumericProgressStep(prevText, text)) {
        animateBannerTextCrossFade(progressNode);
      }
    }
    if (!wasOpen) {
      expandBanner(banner);
    }
  } else {
    if (fillNode) {
      fillNode.classList.remove("is-determinate");
      delete fillNode.dataset.determinate;
      if (fillNode.style.width !== "") {
        fillNode.style.width = "";
      }
    }
    if (!banner.hidden || banner.getAttribute("data-biliscript-closing") === "1") {
      collapseBanner(banner);
    }
  }
  return true;
}

function resetSubtitleSurface(listEl: HTMLElement, mode: SubtitleSurfaceMode): void {
  subtitleScrollFollow.guardLayoutReset();
  clearSubtitleItemIndex(listEl);
  if (mode !== "transcribe-stage2") {
    stage2RenderedRows.delete(listEl);
  }
  surfaceModes.set(listEl, mode);
  listEl.setAttribute("data-surface-mode", mode);
}

export function projectSubtitleList(options?: { searchQuery?: string }): void {
  cancelReadingSubtitleAppend();
  cancelStage2AnchorStabilization();
  const subtitleItems = getReadingSubtitleItems();
  const previewSession = getActiveAsrPreviewSession();
  const renderableBody = getRenderableSubtitleItems();
  const withHours = shouldShowHoursInNote(state.clip, renderableBody);

  const subtitleList = requireActiveById(ids.readingSubtitleList);
  const prevSurfaceMode = surfaceModes.get(subtitleList);
  const transcribing = subtitleItems.length === 0 && isReaderTranscribing();
  const isStage2Preview =
    transcribing && Boolean(previewSession && previewSession.completedChunkIndices.length > 0);
  let capturedScrollAnchor: SubtitleScrollAnchor | null | undefined;
  const getScrollAnchor = (): SubtitleScrollAnchor | null => {
    if (capturedScrollAnchor === undefined) {
      capturedScrollAnchor =
        subtitleItems.length > 0 || isStage2Preview
          ? captureSubtitleScrollAnchor(subtitleList, isStage2Preview)
          : null;
    }
    return capturedScrollAnchor;
  };

  if (subtitleItems.length === 0) {
    if (transcribing) {
      const rawQuery =
        options?.searchQuery !== undefined
          ? options.searchQuery
          : String(activeById(ids.readingSearchInput, "input")?.value || "");
      const searchQuery = rawQuery.trim();
      if (searchQuery) {
        resetSubtitleSurface(subtitleList, "transcribe-search");
        const renderableItems = getRenderableReadingSubtitleItems();
        const matcher = compileSubtitleQuery(searchQuery, "i");
        let matchedHtml = "";
        let matchedCount = 0;
        for (const item of renderableItems) {
          if (matcher.test(item.content)) {
            matchedHtml += buildReadingSubtitleItemHtml(item, withHours);
            matchedCount += 1;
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
        subtitleList.scrollTop = 0;
        syncSubtitleScrollExitLiteState(subtitleList, matchedCount);
        syncScrollTopRecedeState(subtitleList);
        subtitleScrollFollow.guardLayoutReset();
        return;
      }
      if (previewSession && previewSession.completedChunkIndices.length > 0) {
        const videoDuration = Number(state.clip.videoDuration) || 0;
        const { rows: nextRows, items: stage2Items } = buildStage2RowsAndItems(
          previewSession,
          videoDuration,
          withHours
        );
        const prevRows =
          prevSurfaceMode === "transcribe-stage2"
            ? stage2RenderedRows.get(subtitleList)
            : undefined;
        const canPatchInPlace =
          prevRows !== undefined && prevRows.length === subtitleList.children.length;

        if (canPatchInPlace) {
          let prefix = 0;
          while (prefix < prevRows.length && prefix < nextRows.length) {
            const a = prevRows[prefix];
            const b = nextRows[prefix];
            if (!a || !b || a.key !== b.key || a.sub !== b.sub) {
              break;
            }
            prefix += 1;
          }
          if (prefix === prevRows.length && prefix === nextRows.length) {
            syncSubtitleScrollExitLiteState(subtitleList, stage2Items.length);
            return;
          }

          let suffix = 0;
          while (
            prevRows.length - 1 - suffix >= prefix &&
            nextRows.length - 1 - suffix >= prefix
          ) {
            const a = prevRows[prevRows.length - 1 - suffix];
            const b = nextRows[nextRows.length - 1 - suffix];
            if (!a || !b || a.key !== b.key) {
              break;
            }
            suffix += 1;
          }

          const prevEnd = prevRows.length - suffix;
          const nextEnd = nextRows.length - suffix;
          const scrollAnchor = getScrollAnchor();
          const anchorAffected =
            scrollAnchor !== null &&
            (scrollAnchor.childIndex === null || prefix <= scrollAnchor.childIndex);

          if (anchorAffected) {
            subtitleScrollFollow.guardLayoutReset();
          }

          const insertRef = subtitleList.children[prevEnd] ?? null;
          for (let i = prevEnd - 1; i >= prefix; i -= 1) {
            const removedRow = prevRows[i];
            const removedNode = subtitleList.children[i];
            if (removedRow?.kind === "item" && removedNode) {
              unregisterSubtitleItem(subtitleList, removedRow.sub, removedNode);
            }
            removedNode?.remove();
          }
          if (nextEnd > prefix) {
            let middleHtml = "";
            for (let i = prefix; i < nextEnd; i += 1) {
              const row = nextRows[i];
              if (row) {
                middleHtml += buildStage2RowHtml(row, withHours);
              }
            }
            const tpl = resolveCreationDocument(subtitleList).createElement("template");
            tpl.innerHTML = middleHtml;
            subtitleList.insertBefore(tpl.content, insertRef);
            for (let i = prefix; i < nextEnd; i += 1) {
              const row = nextRows[i];
              const insertedNode = subtitleList.children[i];
              if (row?.kind === "item" && isHtmlElement(insertedNode)) {
                registerSubtitleItem(subtitleList, row.sub, insertedNode);
              }
            }
          }

          for (let k = 0; k < suffix; k += 1) {
            const a = prevRows[prevEnd + k];
            const b = nextRows[nextEnd + k];
            const node = subtitleList.children[nextEnd + k];
            if (!a || !b || a.sub === b.sub || !isHtmlElement(node)) {
              continue;
            }
            if (b.kind === "item") {
              if (a.kind === "item") {
                unregisterSubtitleItem(subtitleList, a.sub, node);
              }
              const idxStr = String(b.sub);
              node.dataset.index = idxStr;
              node.dataset.subtitleIndex = idxStr;
              registerSubtitleItem(subtitleList, b.sub, node);
              if (node.classList.contains("is-active")) {
                state.reader.setActiveSubtitleIndex(b.sub);
              }
            } else {
              const bar = node.querySelector<HTMLElement>(`.${TRANSCRIBE_SKELETON_BAR_CLASS}`);
              if (bar) {
                bar.style.width = `${b.sub}%`;
              }
            }
          }

          stage2RenderedRows.set(subtitleList, nextRows);
          if (anchorAffected && scrollAnchor) {
            restoreStage2ScrollAnchor(subtitleList, scrollAnchor, stage2Items);
            subtitleScrollFollow.guardLayoutReset();
          }
          syncSubtitleScrollExitLiteState(subtitleList, stage2Items.length);
          syncScrollTopRecedeState(subtitleList);
          return;
        }

        const scrollAnchor = getScrollAnchor();
        resetSubtitleSurface(subtitleList, "transcribe-stage2");
        let stage2Html = "";
        for (const row of nextRows) {
          stage2Html += buildStage2RowHtml(row, withHours);
        }
        subtitleList.innerHTML = stage2Html;
        indexSubtitleItems(subtitleList, subtitleList.children);
        stage2RenderedRows.set(subtitleList, nextRows);
        if (scrollAnchor) {
          restoreStage2ScrollAnchor(subtitleList, scrollAnchor, stage2Items);
        } else {
          subtitleList.scrollTop = 0;
        }
        syncSubtitleScrollExitLiteState(subtitleList, stage2Items.length);
        syncScrollTopRecedeState(subtitleList);
        subtitleScrollFollow.guardLayoutReset();
        return;
      }
      resetSubtitleSurface(subtitleList, "transcribe-stage1");
      subtitleList.innerHTML = buildTranscribeStage1SkeletonHtml({
        videoDuration: Number(state.clip.videoDuration) || 0,
        withHours
      });
      subtitleList.scrollTop = 0;
      syncSubtitleScrollExitLiteState(subtitleList, 0);
      syncScrollTopRecedeState(subtitleList);
      return;
    }

    resetSubtitleSurface(subtitleList, "empty");
    const isEmpty = state.clip.subtitleFetchState === "empty";
    const isError = state.clip.subtitleFetchState === "error";
    const detailHtml =
      isEmpty && state.clip.noSubtitleDetail
        ? `<div class="biliscript-reading-empty-detail">${escapeHtml(state.clip.noSubtitleDetail)}</div>`
        : "";
    const isPaidBlocked = state.clip.noSubtitleReason === "asr-siliconflow-paid-blocked";
    const manualAsrAction =
      isEmpty && canOfferManualAsrTrigger(state.clip.noSubtitleReason)
        ? `<button type="button" class="biliscript-reading-mini-btn${isPaidBlocked ? "" : " is-primary"}" data-subtitle-action="manual-asr">使用语音转写</button>`
        : "";
    const setupLabel = isPaidBlocked ? "切换免费平台" : "前往设置";
    const setupAction =
      isEmpty && requiresAsrSetup(state.clip.noSubtitleReason)
        ? `<button type="button" class="biliscript-reading-mini-btn${!manualAsrAction || isPaidBlocked ? " is-primary" : ""}" data-subtitle-action="asr-setup">${setupLabel}</button>`
        : "";
    const retryAction =
      isError || (isEmpty && !state.clip.asrPartial?.retryId && getAsrFailureNotice(state.clip.noSubtitleReason)?.remedy === "retry-later")
        ? `<button type="button" class="biliscript-reading-mini-btn" data-subtitle-action="retry-fetch">重新抓取</button>`
        : "";
    const actionsHtml = isPaidBlocked
      ? `${setupAction}${manualAsrAction}${retryAction}`
      : `${manualAsrAction}${setupAction}${retryAction}`;
    const actionsWrap = actionsHtml
      ? `<div class="biliscript-reading-empty-actions">${actionsHtml}</div>`
      : "";
    let emptyTitle = "";
    let emptyCopy = "";
    if (isEmpty && state.clip.noSubtitleReason) {
      const notice = getAsrFailureNotice(state.clip.noSubtitleReason);
      emptyTitle = (notice.cause || "当前视频无字幕").replace(/。+$/, "");
      emptyCopy = notice.remedyText;
    } else {
      emptyTitle = getReadingSubtitlePlaceholderText().replace(/。+$/, "");
    }
    const copyHtml = emptyCopy
      ? `<p class="biliscript-reading-placeholder-copy">${escapeHtml(emptyCopy)}</p>`
      : "";
    subtitleList.innerHTML = `<div class="biliscript-reading-empty"><div class="biliscript-reading-placeholder-title">${escapeHtml(
      emptyTitle
    )}</div>${copyHtml}${detailHtml}${actionsWrap}</div>`;
    if (isEmpty && canUseLocalTracks()) {
      const controls = subtitleList.ownerDocument.createElement("div");
      controls.id = "biliscript-reading-ocr-empty";
      controls.className = "biliscript-ocr-controls";
      const actions = subtitleList.querySelector(".biliscript-reading-empty-actions") ?? subtitleList.firstElementChild;
      actions?.append(controls);
      renderLocalTrackControls(controls);
    }
    subtitleList.scrollTop = 0;
    syncSubtitleScrollExitLiteState(subtitleList, 0);
    syncScrollTopRecedeState(subtitleList);
    if (!(typeof __BILISCRIPT_TARGET__ === "string" && __BILISCRIPT_TARGET__ === "firefox")) {
      void syncOfflineAsrBanner();
    }
    return;
  }

  const scrollAnchor = getScrollAnchor();
  resetSubtitleSurface(subtitleList, "regular");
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
    restoreSubtitleScrollAnchor(
      subtitleList,
      scrollAnchor,
      anchorItem,
      prevSurfaceMode === "transcribe-stage2"
    );
  } else {
    subtitleList.scrollTop = 0;
  }
  syncSubtitleScrollExitLiteState(subtitleList, subtitleItems.length);
  syncScrollTopRecedeState(subtitleList);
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

export interface SyncSiliconFlowPreBillingBannerDeps {
  resolveRuntime?: (deps?: ResolveActiveAsrRuntimeDeps) => Promise<ActiveAsrRuntimeState>;
  readSettings?: () => Promise<Partial<Settings>>;
  now?: () => number;
  onSwitchFreePlatform?: () => void | Promise<void>;
  onDismiss?: () => void | Promise<void>;
}

interface BillingWarningHandlers {
  onSwitchFreePlatform: () => void | Promise<void>;
  onDismiss: () => void | Promise<void>;
}

const billingWarningHandlers = new WeakMap<HTMLElement, BillingWarningHandlers>();
let billingWarningSyncSeq = 0;

function ensureReadingBillingWarningBanner(): HTMLElement | null {
  const existing = activeById(READING_ASR_BILLING_WARNING_ID);
  if (existing) {
    return existing;
  }
  const tabBody = activeById(ids.readingTabBodySubtitle);
  if (!tabBody) {
    return null;
  }
  const doc = resolveCreationDocument(tabBody);
  const aside = doc.createElement("aside");
  aside.id = READING_ASR_BILLING_WARNING_ID;
  aside.className = "biliscript-asr-billing-warning biliscript-reading-asr-billing-warning";
  aside.setAttribute("role", "note");
  aside.hidden = true;
  const transcribeBanner = activeById(ids.readingTranscribeBanner);
  if (transcribeBanner && transcribeBanner.parentNode === tabBody) {
    tabBody.insertBefore(aside, transcribeBanner);
  } else {
    tabBody.prepend(aside);
  }
  return aside;
}

function bindReadingBillingWarningEvents(
  banner: HTMLElement,
  handlers: BillingWarningHandlers
): void {
  const alreadyBound = billingWarningHandlers.has(banner);
  billingWarningHandlers.set(banner, handlers);
  if (alreadyBound) {
    return;
  }
  banner.addEventListener("click", (event) => {
    const actionNode = isElementNode(event.target)
      ? event.target.closest<HTMLElement>("[data-billing-warning-action]")
      : null;
    if (!actionNode) {
      return;
    }
    const action = actionNode.dataset.billingWarningAction;
    const current = billingWarningHandlers.get(banner);
    if (!current) {
      return;
    }
    if (action === "switch-free") {
      event.preventDefault();
      event.stopPropagation();
      void Promise.resolve(current.onSwitchFreePlatform()).catch(() => {});
      return;
    }
    if (action === "dismiss") {
      event.preventDefault();
      event.stopPropagation();
      billingWarningSyncSeq += 1;
      collapseBanner(banner);
      void Promise.resolve(current.onDismiss()).catch(() => {});
    }
  });
}

export async function syncSiliconFlowPreBillingBanner(
  deps: SyncSiliconFlowPreBillingBannerDeps = {}
): Promise<boolean> {
  const banner = ensureReadingBillingWarningBanner();
  if (!banner) {
    return false;
  }
  if (!getSiteCapabilities(state.clip.site).supportsAsr) {
    collapseBanner(banner);
    return false;
  }
  const seq = ++billingWarningSyncSeq;
  const readSettings = deps.readSettings ?? (() => getSettings().catch(() => state.settings));
  const resolveRuntime = deps.resolveRuntime ?? resolveActiveAsrRuntimeState;
  const now = deps.now ?? Date.now;
  let settings: Partial<Settings>;
  let runtime: ActiveAsrRuntimeState;
  try {
    settings = await readSettings();
    runtime = await resolveRuntime({
      getSettings: async () => settings
    });
  } catch {
    if (seq === billingWarningSyncSeq) {
      collapseBanner(banner);
    }
    return false;
  }
  if (seq !== billingWarningSyncSeq) {
    return false;
  }
  const visible = shouldShowSiliconFlowPreBillingNotice(runtime.activeProvider, settings, now());
  if (!visible) {
    collapseBanner(banner);
    return false;
  }
  const wasOpen = isBannerVisuallyOpen(banner);
  const existingTextEl = banner.querySelector<HTMLElement>(".biliscript-asr-billing-warning-text");
  banner.dataset.billingWarning = "siliconflow-xingchen";
  if (existingTextEl) {
    if (existingTextEl.textContent !== SILICONFLOW_PRE_BILLING_NOTICE_TEXT) {
      existingTextEl.textContent = SILICONFLOW_PRE_BILLING_NOTICE_TEXT;
      if (wasOpen) {
        animateBannerTextCrossFade(existingTextEl);
      }
    }
  } else {
    banner.innerHTML = `<div class="biliscript-asr-billing-warning-inner"><div class="biliscript-asr-billing-warning-body"><div class="biliscript-asr-billing-warning-text">${escapeHtml(
      SILICONFLOW_PRE_BILLING_NOTICE_TEXT
    )}</div><div class="biliscript-asr-billing-warning-actions"><button type="button" class="biliscript-asr-billing-warning-action" data-billing-warning-action="switch-free">切换免费平台</button></div></div><button type="button" class="biliscript-asr-billing-warning-close" data-billing-warning-action="dismiss" aria-label="关闭提醒" title="12/14 前不再提示">×</button></div>`;
  }
  bindReadingBillingWarningEvents(banner, {
    onSwitchFreePlatform: deps.onSwitchFreePlatform ?? (() => beginReaderAsrSetupFlow()),
    onDismiss: deps.onDismiss ?? persistSiliconFlowPreBillingDismissed
  });
  if (!wasOpen) {
    expandBanner(banner);
  }
  return true;
}

export interface SyncTranscribeStatusOptions {
  readonly syncAuxiliaryBanners?: boolean;
}

export function syncTranscribeStatus(options?: SyncTranscribeStatusOptions): void {
  const transcribing = isReaderTranscribing();
  if (!updateBannerElements(transcribing)) {
    return;
  }
  if (options?.syncAuxiliaryBanners !== false) {
    void syncSiliconFlowPreBillingBanner();
    if (!(typeof __BILISCRIPT_TARGET__ === "string" && __BILISCRIPT_TARGET__ === "firefox")) {
      void syncOfflineAsrBanner();
    }
  }
  const subtitleList = activeById(ids.readingSubtitleList);
  if (!subtitleList) {
    return;
  }
  const transcribeMounted = isTranscribeSurfaceMode(surfaceModes.get(subtitleList));
  if (transcribing !== transcribeMounted) {
    projectSubtitleList();
  }
}

export const updateReadingTranscribeBanner = syncTranscribeStatus;

export function handleAsrPreviewUpdated(onAfterListProjected?: () => void): void {
  projectSubtitleList();
  updateBannerElements(isReaderTranscribing());
  onAfterListProjected?.();
}

export function clearSubtitleListSurface(listEl: HTMLElement | null): void {
  cancelStage2AnchorStabilization();
  if (!listEl) {
    return;
  }
  surfaceModes.delete(listEl);
  stage2RenderedRows.delete(listEl);
  listEl.removeAttribute("data-surface-mode");
  syncSubtitleScrollExitLiteState(listEl, 0);
  clearSubtitleItemIndex(listEl);
  listEl.textContent = "";
  listEl.scrollTop = 0;
  syncScrollTopRecedeState(listEl);
}

let bannerStatusBound = false;
export function bindTranscribeStatusBus(): void {
  if (bannerStatusBound) {
    return;
  }
  bannerStatusBound = true;
  if (!(typeof __BILISCRIPT_TARGET__ === "string" && __BILISCRIPT_TARGET__ === "firefox")) {
    bindOfflineAsrBannerBus();
  }
  subscribeSubtitleStatusPhase(() => {
    if (state.reader.readingViewOpen) {
      syncTranscribeStatus();
    }
  });
  watchStorageKeys(
    () => {
      if (state.reader.readingViewOpen) {
        void syncSiliconFlowPreBillingBanner();
        if (!(typeof __BILISCRIPT_TARGET__ === "string" && __BILISCRIPT_TARGET__ === "firefox")) {
          void syncOfflineAsrBanner();
        }
      }
    },
    {
      sync: [ASR_PROVIDERS_STORAGE, "activeAsrProviderId", "asrSiliconFlowPreBillingDismissed"]
    }
  );
}
