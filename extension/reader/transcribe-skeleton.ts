import { decideChunks, resolveChunkPlan, type AudioChunkPlanInput } from "../asr/chunker.js";
import type { ReaderAsrPreviewIsland, ReaderAsrPreviewSession } from "../core/state.js";
import { formatClock } from "../shared/clock-text.js";
import { escapeHtml } from "../shared/string-utils.js";

export const TRANSCRIBE_SKELETON_CLASS = "biliscript-reading-skeleton";
export const TRANSCRIBE_SKELETON_ROW_CLASS = "biliscript-reading-skeleton-row";
export const TRANSCRIBE_SKELETON_TIME_CLASS = "biliscript-reading-skeleton-time";
export const TRANSCRIBE_SKELETON_LINES_CLASS = "biliscript-reading-skeleton-lines";
export const TRANSCRIBE_SKELETON_BAR_CLASS = "biliscript-reading-skeleton-bar";
export const TRANSCRIBE_SKELETON_TIMELESS_CLASS = "is-timeless";
export const TRANSCRIBE_SKELETON_COMPACT_CLASS = "is-compact";

export const STAGE2_MAX_TAIL_SLOTS = 12;
export const STAGE2_TIMELESS_TAIL_SLOTS = 6;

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

export function buildStage1SkeletonTimestamps(videoDuration: number): number[] | null {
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

export function buildTranscribeStage1SkeletonHtml(options: {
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

export function estimateTotalChunksFromPlan(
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

export function resolveChunkStartSeconds(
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

export interface TranscribeProgressState {
  determinate: boolean;
  percent: number | null;
  text: string | null;
}

export function computeTranscribeProgressState(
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

export type Stage2TimelineEntry =
  | { kind: "island"; island: ReaderAsrPreviewIsland }
  | { kind: "gap"; chunkIndex: number | null; startSec: number | null };

export function buildTranscribeStage2TimelineEntries(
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

  // [0 .. lastCompletedIndex] 按时间序混排已到达连续岛屿与未到达空洞（单片一行）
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

  // lastCompletedIndex 之后的尾部未到达区域（最多 12 个槽位；未知时长且切片未完时最多 6 个无时间戳槽）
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

  // videoDuration <= 0 且 !slicingCompleted
  for (let i = 0; i < STAGE2_TIMELESS_TAIL_SLOTS; i += 1) {
    entries.push({
      kind: "gap",
      chunkIndex: null,
      startSec: null
    });
  }
  return entries;
}

export function buildTranscribeStage2CompactSlotHtml(options: {
  chunkIndex: number | null;
  startSec: number | null;
  withHours: boolean;
  rowIndex: number;
}): string {
  const width = STAGE2_COMPACT_BAR_WIDTHS[options.rowIndex % STAGE2_COMPACT_BAR_WIDTHS.length] ?? 72;
  const barHtml = `<span class="${TRANSCRIBE_SKELETON_BAR_CLASS}" style="width:${width}%"></span>`;
  const chunkAttr =
    options.chunkIndex !== null ? ` data-skeleton-chunk-index="${options.chunkIndex}"` : "";
  if (options.startSec === null) {
    return `<div class="${TRANSCRIBE_SKELETON_ROW_CLASS} ${TRANSCRIBE_SKELETON_COMPACT_CLASS} ${TRANSCRIBE_SKELETON_TIMELESS_CLASS}" data-skeleton-stage="2"${chunkAttr} aria-hidden="true"><div class="${TRANSCRIBE_SKELETON_LINES_CLASS}">${barHtml}</div></div>`;
  }
  const hours = options.withHours ? "always" : "never";
  return `<div class="${TRANSCRIBE_SKELETON_ROW_CLASS} ${TRANSCRIBE_SKELETON_COMPACT_CLASS}" data-skeleton-stage="2"${chunkAttr} data-seconds="${options.startSec}" aria-hidden="true"><span class="${TRANSCRIBE_SKELETON_TIME_CLASS}">${escapeHtml(
    formatClock(options.startSec, { hours })
  )}</span><div class="${TRANSCRIBE_SKELETON_LINES_CLASS}">${barHtml}</div></div>`;
}

export function hasTranscribeSkeleton(listEl: HTMLElement | null): boolean {
  return Boolean(listEl?.querySelector("[data-skeleton-stage]"));
}
