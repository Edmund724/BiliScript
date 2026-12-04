import { formatClock } from "../shared/clock-text.js";
import { escapeHtml } from "../shared/string-utils.js";

export const TRANSCRIBE_SKELETON_CLASS = "biliscript-reading-skeleton";
export const TRANSCRIBE_SKELETON_ROW_CLASS = "biliscript-reading-skeleton-row";
export const TRANSCRIBE_SKELETON_TIME_CLASS = "biliscript-reading-skeleton-time";
export const TRANSCRIBE_SKELETON_LINES_CLASS = "biliscript-reading-skeleton-lines";
export const TRANSCRIBE_SKELETON_BAR_CLASS = "biliscript-reading-skeleton-bar";
export const TRANSCRIBE_SKELETON_TIMELESS_CLASS = "is-timeless";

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

export function hasTranscribeSkeleton(listEl: HTMLElement | null): boolean {
  return Boolean(listEl?.querySelector(`.${TRANSCRIBE_SKELETON_CLASS}`));
}
