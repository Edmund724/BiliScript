import type { SubtitleBodyItem } from "../shared/video-dto.js";

export interface AlignableMainSegment {
  from: number;
  to: number;
}

export interface SecondaryAlignment {
  query(main: AlignableMainSegment): string | null;
}

export interface ReadySecondarySubtitle {
  id: string;
  url: string;
  body: SubtitleBodyItem[];
}

export interface SecondaryLineSource {
  from?: unknown;
  to?: unknown;
}

export type SecondaryLineResolver = (item: SecondaryLineSource) => string | null;

interface NormalizedSegment {
  from: number;
  to: number;
  content: string;
}

function normalizeSecondary(
  secondary: readonly SubtitleBodyItem[] | null | undefined
): NormalizedSegment[] {
  const out: NormalizedSegment[] = [];
  for (const item of secondary || []) {
    const content = String(item?.content ?? "").trim();
    if (!content) {
      continue;
    }
    out.push({
      from: Number(item?.from ?? 0) || 0,
      to: Number(item?.to ?? 0) || 0,
      content
    });
  }
  return out;
}

export function buildSecondaryAlignment(
  secondary: readonly SubtitleBodyItem[] | null | undefined
): SecondaryAlignment {
  const segments = normalizeSecondary(secondary);
  const froms = segments.map((segment) => segment.from);
  return {
    query(main: AlignableMainSegment): string | null {
      const mainFrom = Number(main?.from ?? 0) || 0;
      const mainTo = Number(main?.to ?? 0) || 0;
      if (!(mainTo > mainFrom)) {
        return null;
      }
      let left = 0;
      let right = froms.length;
      while (left < right) {
        const mid = (left + right) >> 1;
        const midFrom = froms[mid];
        if (midFrom !== undefined && midFrom <= mainFrom) {
          left = mid + 1;
        } else {
          right = mid;
        }
      }
      const parts: string[] = [];
      for (let index = Math.max(0, left - 1); index < segments.length; index += 1) {
        const segment = segments[index];
        if (!segment || segment.from >= mainTo) {
          break;
        }
        if (Math.min(segment.to, mainTo) > Math.max(segment.from, mainFrom)) {
          parts.push(segment.content);
        }
      }
      return parts.length ? parts.join(" ") : null;
    }
  };
}

export function createSecondaryAlignmentMemoizer(): (
  body: readonly SubtitleBodyItem[]
) => SecondaryAlignment {
  let memoizedBody: unknown = null;
  let memoizedAlignment: SecondaryAlignment | null = null;
  return (body: readonly SubtitleBodyItem[]): SecondaryAlignment => {
    if (memoizedBody !== body || !memoizedAlignment) {
      memoizedAlignment = buildSecondaryAlignment(body);
      memoizedBody = body;
    }
    return memoizedAlignment;
  };
}

export function createSecondaryLineResolverForBody(
  body: readonly SubtitleBodyItem[] | null | undefined,
  buildAlignment: (items: readonly SubtitleBodyItem[]) => SecondaryAlignment = buildSecondaryAlignment
): SecondaryLineResolver | undefined {
  if (!Array.isArray(body) || body.length === 0) {
    return undefined;
  }
  const alignment = buildAlignment(body);
  return (item) =>
    alignment.query({
      from: Number(item?.from ?? 0) || 0,
      to: Number(item?.to ?? 0) || 0
    });
}

const ACTIVE_SUBTITLE_BACKWARD_SCAN_LIMIT = 8;

function subtitleActiveRange(item: SecondaryLineSource | undefined): { from: number; to: number } {
  const from = Number(item?.from || 0) || 0;
  const rawTo = Number(item?.to || 0) || 0;
  return { from, to: rawTo > from ? rawTo : from + 2 };
}

export function findActiveSubtitleIndexInItems(
  items: readonly SecondaryLineSource[],
  currentTime: number
): number {
  if (!Array.isArray(items) || items.length === 0 || !Number.isFinite(currentTime)) {
    return -1;
  }
  let lo = 0;
  let hi = items.length - 1;
  let candidate = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if ((Number(items[mid]?.from || 0) || 0) <= currentTime) {
      candidate = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  if (candidate < 0) {
    return -1;
  }
  for (
    let i = candidate, scanned = 0;
    i >= 0 && scanned <= ACTIVE_SUBTITLE_BACKWARD_SCAN_LIMIT;
    i -= 1, scanned += 1
  ) {
    const { from, to } = subtitleActiveRange(items[i]);
    if (currentTime >= from && currentTime < to) {
      return i;
    }
  }
  return -1;
}
