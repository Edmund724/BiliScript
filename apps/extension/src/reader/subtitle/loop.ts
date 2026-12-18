import type { SubtitleBodyItem } from "@biliscript/core/shared/video-dto";
import type { VideoPlayerRangeSessionState } from "../video-player-controller.js";

export const SUBTITLE_LOOP_TAIL_PAD_SECONDS = 0.2;
export const SUBTITLE_LOOP_NEXT_OVERLAP_CAP_SECONDS = 0.08;
export const SUBTITLE_LOOP_OUTSIDE_TOLERANCE_SECONDS = 0.05;
export const SUBTITLE_LOOP_PRE_FIRST_WINDOW_SECONDS = 2;
export const SUBTITLE_MIN_AB_LOOP_SPAN_SECONDS = 0.2;

export interface ComputedSubtitleLoopRange {
  from: number;
  to: number;
  startIndex: number;
  endIndex: number;
  label: string;
}

function finiteNonNegative(value: unknown): number | null {
  const num = Number(value);
  return Number.isFinite(num) && num >= 0 ? num : null;
}

function buildSubtitleLoopLabel(
  items: readonly SubtitleBodyItem[],
  startIndex: number,
  endIndex: number
): string {
  const firstText = String(items[startIndex]?.content ?? "")
    .replace(/\s+/g, " ")
    .trim();
  const count = endIndex - startIndex + 1;
  if (count <= 1) {
    return firstText || "单句复读";
  }
  return firstText ? `${firstText}（共 ${count} 句）` : `共 ${count} 句字幕`;
}

export function computeSubtitleLoopRange(
  items: readonly SubtitleBodyItem[],
  startIdx: number,
  endIdx: number,
  duration?: number
): ComputedSubtitleLoopRange | null {
  if (!Array.isArray(items) || items.length === 0) {
    return null;
  }
  if (!Number.isInteger(startIdx) || !Number.isInteger(endIdx)) {
    return null;
  }
  const startIndex = Math.min(startIdx, endIdx);
  const endIndex = Math.max(startIdx, endIdx);
  if (startIndex < 0 || endIndex >= items.length) {
    return null;
  }

  const firstItem = items[startIndex];
  const lastItem = items[endIndex];
  const nextItem = items[endIndex + 1];
  const rawFrom = finiteNonNegative(firstItem?.from);
  if (rawFrom === null) {
    return null;
  }

  const candidateTo = finiteNonNegative(lastItem?.to);
  const nextFrom = finiteNonNegative(nextItem?.from);
  let rawTo =
    candidateTo !== null && candidateTo > rawFrom
      ? candidateTo
      : nextFrom !== null && nextFrom > rawFrom
        ? nextFrom
        : rawFrom + 1;

  let paddedTo = rawTo + SUBTITLE_LOOP_TAIL_PAD_SECONDS;
  if (nextFrom !== null && nextFrom > rawTo) {
    paddedTo = Math.min(paddedTo, nextFrom + SUBTITLE_LOOP_NEXT_OVERLAP_CAP_SECONDS);
  }
  if (typeof duration === "number" && Number.isFinite(duration) && duration > 0) {
    if (rawFrom >= duration) {
      return null;
    }
    paddedTo = Math.min(paddedTo, duration);
  }
  if (paddedTo <= rawFrom) {
    return null;
  }

  return {
    from: rawFrom,
    to: paddedTo,
    startIndex,
    endIndex,
    label: buildSubtitleLoopLabel(items, startIndex, endIndex)
  };
}

export function resolveSubtitleIndexForTime(
  items: readonly SubtitleBodyItem[],
  currentTime: number
): number {
  if (!Array.isArray(items) || items.length === 0 || !Number.isFinite(currentTime) || currentTime < 0) {
    return -1;
  }

  let lastStartedIndex = -1;
  for (let i = 0; i < items.length; i += 1) {
    const item = items[i];
    const from = finiteNonNegative(item?.from);
    if (from === null) {
      continue;
    }
    const rawTo = finiteNonNegative(item?.to);
    const nextFrom = finiteNonNegative(items[i + 1]?.from);
    const to =
      rawTo !== null && rawTo > from
        ? rawTo
        : nextFrom !== null && nextFrom > from
          ? nextFrom
          : from;

    if (currentTime >= from && currentTime <= to) {
      return i;
    }
    if (from <= currentTime) {
      lastStartedIndex = i;
    }
  }

  if (lastStartedIndex >= 0) {
    return lastStartedIndex;
  }

  const firstFrom = finiteNonNegative(items[0]?.from);
  if (firstFrom !== null && firstFrom - currentTime <= SUBTITLE_LOOP_PRE_FIRST_WINDOW_SECONDS) {
    return 0;
  }
  return -1;
}

export function isSubtitleClickOutsideAbLoop(
  rangeState: VideoPlayerRangeSessionState,
  targetFrom: number
): boolean {
  if (rangeState.mode !== "ab-loop" || !Number.isFinite(targetFrom)) {
    return false;
  }
  return (
    targetFrom < rangeState.from - SUBTITLE_LOOP_OUTSIDE_TOLERANCE_SECONDS ||
    targetFrom > rangeState.to + SUBTITLE_LOOP_OUTSIDE_TOLERANCE_SECONDS
  );
}
