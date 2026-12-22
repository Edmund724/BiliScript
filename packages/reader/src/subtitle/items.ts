import { state, type State } from "../state/page-state.js";
import { getRenderableSubtitleItems } from "../state/transcribing.js";
import type { SpeechReview } from "@biliscript/core/shared/video-dto";

export interface ReadingSubtitleItem {
  index: number;
  from: number;
  to: number;
  content: string;
  ocrUncertain?: boolean;
  reviewLabel?: "校对" | "补句";
}

interface SubtitleBodyItemLike {
  from?: unknown;
  to?: unknown;
  content?: unknown;
  ocrUncertain?: unknown;
  speechReview?: SpeechReview;
}

const readingSubtitleItemsCache = new WeakMap<object, ReadingSubtitleItem[]>();

export function getReadingSubtitleItems(
  body: readonly SubtitleBodyItemLike[] = state.clip.subtitleBody
): ReadingSubtitleItem[] {
  if (Array.isArray(body)) {
    const cached = readingSubtitleItemsCache.get(body);
    if (cached) {
      return cached;
    }
    const items = buildReadingSubtitleItems(body);
    readingSubtitleItemsCache.set(body, items);
    return items;
  }
  return buildReadingSubtitleItems([]);
}

export function getRenderableReadingSubtitleItems(s: State = state): ReadingSubtitleItem[] {
  return getReadingSubtitleItems(getRenderableSubtitleItems(s));
}

function buildReadingSubtitleItems(body: readonly SubtitleBodyItemLike[]): ReadingSubtitleItem[] {
  return body
    .map((item, index): ReadingSubtitleItem => {
      const review = item?.speechReview;
      return {
        index,
        from: Number(item?.from || 0) || 0,
        to: Number(item?.to || 0) || 0,
        content: String(item?.content || "").trim(),
        ...(item?.ocrUncertain === true ? { ocrUncertain: true } : {}),
        ...(review && !review.confirmed ? { reviewLabel: review.picture ? "校对" : "补句" } : {})
      };
    })
    .filter((item) => item.content);
}
