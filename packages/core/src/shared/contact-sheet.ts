export const CONTACT_SHEET_PATCH_SIZE = 32;
export const CONTACT_SHEET_DEFAULT_WIDTH = 960;
export const CONTACT_SHEET_DEFAULT_GAP_PX = 4;
export const CONTACT_SHEET_DEFAULT_ASPECT_RATIO = 16 / 9;
export const CONTACT_SHEET_DEFAULT_PEAK_COUNT = 6;
export const CONTACT_SHEET_SPARSE_MIN_TOTAL_DANMAKU = 8;
export const CONTACT_SHEET_SPARSE_MIN_SIGNAL_BUCKETS = 3;
export const CONTACT_SHEET_MAX_SIGNAL_BONUS = 3;

export type ContactSheetMode = "storyboard" | "slides" | "peaks";
export type ContactSheetLayoutKind = "grid" | "weighted(2+4)";
export type ContactSheetCellRole = "regular" | "primary" | "secondary";

export interface ContactSheetCell {
  readonly index: number;
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  readonly role: ContactSheetCellRole;
  readonly rank?: number;
}

export interface ContactSheetLayout {
  readonly mode: ContactSheetMode;
  readonly layoutKind: ContactSheetLayoutKind;
  readonly canvasWidth: number;
  readonly canvasHeight: number;
  readonly gapPx: number;
  readonly patchSize: number;
  readonly columns: number;
  readonly rows: number;
  readonly cells: readonly ContactSheetCell[];
}

export interface ContactSheetPlanOptions {
  readonly mode: ContactSheetMode;
  readonly frameCount: number;
  readonly targetWidth?: number;
  readonly gapPx?: number;
  readonly aspectRatio?: number;
  readonly patchSize?: number;
}

export interface ContactSheetBadgeInput {
  readonly timestampSec: number;
  readonly mode?: ContactSheetMode;
  readonly rank?: number;
  readonly danmakuCount?: number;
  readonly useHours?: boolean;
}

export interface DanmakuSignalTerm {
  readonly term: string;
  readonly weight: number;
}

export const DANMAKU_SIGNAL_TERMS: readonly DanmakuSignalTerm[] = [
  { term: "前方高能", weight: 2.5 },
  { term: "高能预警", weight: 2.5 },
  { term: "记笔记", weight: 3 },
  { term: "课代表", weight: 2.5 },
  { term: "名场面", weight: 2 },
  { term: "截图", weight: 3 },
  { term: "板书", weight: 3 },
  { term: "ppt", weight: 3 },
  { term: "总结", weight: 2.5 },
  { term: "公式", weight: 2.5 },
  { term: "重点", weight: 2 },
  { term: "笔记", weight: 2 },
  { term: "干货", weight: 2 },
  { term: "高能", weight: 2 },
  { term: "核能", weight: 2 },
  { term: "收藏", weight: 1.5 }
];

export interface DanmakuPeakInputItem {
  readonly timeSec: number;
  readonly content?: string;
  readonly count?: number;
  readonly weight?: number;
}

export interface SelectPeakTimestampsOptions {
  readonly durationSec: number;
  readonly count?: number;
  readonly items: readonly DanmakuPeakInputItem[];
  readonly bucketSec?: number;
  readonly minGapSec?: number;
  readonly minTotalDanmaku?: number;
  readonly minSignalBuckets?: number;
}

export interface PeakTimestampItem {
  readonly timeSec: number;
  readonly rank: number;
  readonly rawCount: number;
  readonly weightedScore: number;
  readonly matchedSignal: boolean;
}

export type PeakFallbackReason = "insufficient_danmaku" | "insufficient_buckets";

export interface PeakTimestampSelection {
  readonly items: readonly PeakTimestampItem[];
  readonly timestamps: readonly number[];
  readonly usedFallback: boolean;
  readonly fallbackReason?: PeakFallbackReason;
  readonly totalRawCount: number;
  readonly bucketSec: number;
}

export function isContactSheetMode(value: unknown): value is ContactSheetMode {
  return value === "storyboard" || value === "slides" || value === "peaks";
}

export function parseContactSheetMode(value: unknown): ContactSheetMode {
  if (isContactSheetMode(value)) {
    return value;
  }
  throw new Error('sheetMode 必须是 "storyboard"、"slides" 或 "peaks"');
}

export function alignToPatch(value: number, patchSize = CONTACT_SHEET_PATCH_SIZE): number {
  if (!Number.isInteger(patchSize) || patchSize <= 0) {
    throw new Error("patchSize 必须是正整数");
  }
  if (!Number.isFinite(value) || value <= 0) {
    return patchSize;
  }
  return Math.ceil(value / patchSize) * patchSize;
}

function resolveGridDimensions(frameCount: number): readonly [number, number] {
  if (frameCount <= 1) return [1, 1];
  if (frameCount === 2) return [2, 1];
  if (frameCount <= 4) return [2, 2];
  if (frameCount <= 6) return [3, 2];
  if (frameCount <= 9) return [3, 3];
  const cols = 4;
  return [cols, Math.ceil(frameCount / cols)];
}

function splitSpan(total: number, parts: number): number[] {
  const safeTotal = Math.max(parts, total);
  const base = Math.floor(safeTotal / parts);
  const remainder = safeTotal - base * parts;
  return Array.from({ length: parts }, (_, index) => (index < remainder ? base + 1 : base));
}

export function planContactSheetLayout(options: ContactSheetPlanOptions): ContactSheetLayout {
  const { mode, frameCount } = options;
  if (!Number.isInteger(frameCount) || frameCount < 1) {
    throw new Error("frameCount 必须是大于或等于 1 的整数");
  }
  const patchSize = options.patchSize ?? CONTACT_SHEET_PATCH_SIZE;
  if (!Number.isInteger(patchSize) || patchSize <= 0) {
    throw new Error("patchSize 必须是正整数");
  }
  const rawGap = options.gapPx ?? CONTACT_SHEET_DEFAULT_GAP_PX;
  const gapPx = Number.isFinite(rawGap) && rawGap >= 0 ? Math.floor(rawGap) : CONTACT_SHEET_DEFAULT_GAP_PX;
  const rawAspect = options.aspectRatio ?? CONTACT_SHEET_DEFAULT_ASPECT_RATIO;
  const aspectRatio =
    Number.isFinite(rawAspect) && rawAspect > 0 ? rawAspect : CONTACT_SHEET_DEFAULT_ASPECT_RATIO;

  const targetWidth = options.targetWidth ?? CONTACT_SHEET_DEFAULT_WIDTH;
  const useWeighted = mode === "peaks" && frameCount >= 3;

  if (useWeighted) {
    const topCols = 2;
    const bottomCount = frameCount - topCols;
    const bottomCols = Math.min(4, bottomCount);
    const bottomRows = Math.ceil(bottomCount / bottomCols);
    const minCanvasWidth = Math.max(patchSize, bottomCols + (bottomCols + 1) * gapPx);
    const canvasWidth = alignToPatch(Math.max(targetWidth, minCanvasWidth), patchSize);

    const topWidths = splitSpan(canvasWidth - gapPx * (topCols + 1), topCols);
    const bottomWidths = splitSpan(canvasWidth - gapPx * (bottomCols + 1), bottomCols);
    const primaryBaseH = Math.max(1, Math.round((topWidths[0] ?? 1) / aspectRatio));
    const secondaryBaseH = Math.max(
      1,
      bottomCount === 1
        ? Math.round((Math.floor((canvasWidth - gapPx * 5) / 4)) / aspectRatio)
        : Math.round((bottomWidths[0] ?? 1) / aspectRatio)
    );
    const rawHeight =
      gapPx + primaryBaseH + gapPx + bottomRows * secondaryBaseH + bottomRows * gapPx;
    const canvasHeight = alignToPatch(rawHeight, patchSize);
    const extraHeight = Math.max(0, canvasHeight - rawHeight);
    const primaryHeight = primaryBaseH + extraHeight;

    const cells: ContactSheetCell[] = [];
    let topX = gapPx;
    for (let col = 0; col < topCols; col += 1) {
      const width = topWidths[col] ?? 1;
      cells.push({
        index: col,
        x: topX,
        y: gapPx,
        width,
        height: primaryHeight,
        role: "primary",
        rank: col + 1
      });
      topX += width + gapPx;
    }

    let bottomY = gapPx + primaryHeight + gapPx;
    for (let row = 0; row < bottomRows; row += 1) {
      let bottomX = gapPx;
      for (let col = 0; col < bottomCols; col += 1) {
        const index = topCols + row * bottomCols + col;
        if (index >= frameCount) {
          break;
        }
        const width = bottomWidths[col] ?? 1;
        cells.push({
          index,
          x: bottomX,
          y: bottomY,
          width,
          height: secondaryBaseH,
          role: "secondary",
          rank: index + 1
        });
        bottomX += width + gapPx;
      }
      bottomY += secondaryBaseH + gapPx;
    }

    return {
      mode,
      layoutKind: "weighted(2+4)",
      canvasWidth,
      canvasHeight,
      gapPx,
      patchSize,
      columns: bottomCols,
      rows: 1 + bottomRows,
      cells
    };
  }

  const [cols, rows] = resolveGridDimensions(frameCount);
  const minCanvasWidth = Math.max(patchSize, cols + (cols + 1) * gapPx);
  const canvasWidth = alignToPatch(Math.max(targetWidth, minCanvasWidth), patchSize);
  const colWidths = splitSpan(canvasWidth - gapPx * (cols + 1), cols);
  const baseCellH = Math.max(1, Math.round((colWidths[0] ?? 1) / aspectRatio));
  const rawHeight = rows * baseCellH + (rows + 1) * gapPx;
  const canvasHeight = alignToPatch(rawHeight, patchSize);
  const rowHeights = splitSpan(canvasHeight - gapPx * (rows + 1), rows);

  const cells: ContactSheetCell[] = [];
  let y = gapPx;
  for (let row = 0; row < rows; row += 1) {
    const height = rowHeights[row] ?? 1;
    let x = gapPx;
    for (let col = 0; col < cols; col += 1) {
      const index = row * cols + col;
      if (index >= frameCount) {
        break;
      }
      const width = colWidths[col] ?? 1;
      cells.push({
        index,
        x,
        y,
        width,
        height,
        role: "regular",
        ...(mode === "peaks" ? { rank: index + 1 } : {})
      });
      x += width + gapPx;
    }
    y += height + gapPx;
  }

  return {
    mode,
    layoutKind: "grid",
    canvasWidth,
    canvasHeight,
    gapPx,
    patchSize,
    columns: cols,
    rows,
    cells
  };
}

function pad2(value: number): string {
  return String(value).padStart(2, "0");
}

function formatSheetClock(seconds: number, useHours = false): string {
  const total = Math.max(0, Math.floor(Number.isFinite(seconds) ? seconds : 0));
  const second = total % 60;
  const withHours = useHours || total >= 3600;
  if (!withHours) {
    return `${pad2(Math.floor(total / 60))}:${pad2(second)}`;
  }
  const hour = Math.floor(total / 3600);
  const minute = Math.floor((total % 3600) / 60);
  return `${hour}:${pad2(minute)}:${pad2(second)}`;
}

export function formatContactSheetBadge(item: ContactSheetBadgeInput): string {
  const clock = formatSheetClock(item.timestampSec, item.useHours === true);
  const rank = item.rank;
  const count = item.danmakuCount;
  const hasRank = rank !== undefined && Number.isFinite(rank) && rank > 0;
  const hasCount = count !== undefined && Number.isFinite(count) && count >= 0;
  const rankPrefix = hasRank ? `#${Math.floor(rank)} ` : "";
  const countSuffix = hasCount ? ` · ${Math.floor(count)}` : "";
  if (item.mode === "peaks" || hasRank || hasCount) {
    return `${rankPrefix}${clock}${countSuffix}`;
  }
  return clock;
}

function roundTenth(value: number): number {
  return Math.round(value * 10) / 10;
}

function roundThousandth(value: number): number {
  return Math.round(value * 1000) / 1000;
}

export function selectStoryboardTimestamps(durationSec: number, count: number): number[] {
  if (!Number.isFinite(durationSec) || durationSec <= 0 || !Number.isInteger(count) || count <= 0) {
    return [];
  }
  const maxTime = durationSec >= 1 ? durationSec - 0.1 : durationSec;
  const out: number[] = [];
  for (let i = 0; i < count; i += 1) {
    const raw = ((i + 0.5) / count) * durationSec;
    const clamped = Math.max(0, Math.min(maxTime, raw));
    const rounded = roundTenth(clamped);
    if (out.length === 0 || out[out.length - 1] !== rounded) {
      out.push(rounded);
    }
  }
  return out;
}

export function computeDanmakuSignalWeight(content: string): number {
  const normalized = content.trim().toLowerCase();
  if (!normalized) {
    return 1;
  }
  let maxBonus = 0;
  for (const entry of DANMAKU_SIGNAL_TERMS) {
    if (normalized.includes(entry.term)) {
      if (entry.weight > maxBonus) {
        maxBonus = entry.weight;
      }
    }
  }
  return 1 + Math.min(CONTACT_SHEET_MAX_SIGNAL_BONUS, maxBonus);
}

export function resolveDanmakuBucketSec(durationSec: number): number {
  return durationSec <= 120 ? 5 : durationSec <= 900 ? 10 : 30;
}

interface PeakBucket {
  startSec: number;
  endSec: number;
  rawCount: number;
  weightedScore: number;
  matchedSignal: boolean;
}

function buildStoryboardFallback(
  durationSec: number,
  count: number,
  reason: PeakFallbackReason,
  totalRawCount: number,
  bucketSec: number
): PeakTimestampSelection {
  const timestamps = selectStoryboardTimestamps(durationSec, count);
  return {
    items: timestamps.map((timeSec, index) => ({
      timeSec,
      rank: index + 1,
      rawCount: 0,
      weightedScore: 0,
      matchedSignal: false
    })),
    timestamps,
    usedFallback: true,
    fallbackReason: reason,
    totalRawCount,
    bucketSec
  };
}

export function selectPeakTimestamps(options: SelectPeakTimestampsOptions): PeakTimestampSelection {
  const durationSec = options.durationSec;
  const count = options.count ?? CONTACT_SHEET_DEFAULT_PEAK_COUNT;
  if (!Number.isFinite(durationSec) || durationSec <= 0 || !Number.isInteger(count) || count <= 0) {
    return {
      items: [],
      timestamps: [],
      usedFallback: true,
      fallbackReason: "insufficient_danmaku",
      totalRawCount: 0,
      bucketSec: options.bucketSec ?? 5
    };
  }
  const bucketSec =
    options.bucketSec !== undefined && Number.isFinite(options.bucketSec) && options.bucketSec > 0
      ? options.bucketSec
      : resolveDanmakuBucketSec(durationSec);
  const minGapSec =
    options.minGapSec !== undefined && Number.isFinite(options.minGapSec) && options.minGapSec >= 0
      ? options.minGapSec
      : Math.max(bucketSec, Math.min(30, Math.floor(durationSec / Math.max(2, count * 2))));
  const minTotalDanmaku = options.minTotalDanmaku ?? CONTACT_SHEET_SPARSE_MIN_TOTAL_DANMAKU;
  const minSignalBuckets = options.minSignalBuckets ?? CONTACT_SHEET_SPARSE_MIN_SIGNAL_BUCKETS;

  const buckets = new Map<number, PeakBucket>();
  let totalRawCount = 0;

  for (const item of options.items) {
    if (!Number.isFinite(item.timeSec) || item.timeSec < 0 || item.timeSec > durationSec) {
      continue;
    }
    const itemCount =
      item.count !== undefined && Number.isFinite(item.count) && item.count > 0
        ? Math.floor(item.count)
        : 1;
    const signalWeight = typeof item.content === "string" ? computeDanmakuSignalWeight(item.content) : 1;
    const effectiveWeight =
      item.weight !== undefined && Number.isFinite(item.weight) && item.weight > 0
        ? item.weight
        : signalWeight;

    const bucketIndex = Math.floor(Math.min(Math.max(0, durationSec - 0.001), item.timeSec) / bucketSec);
    const startSec = bucketIndex * bucketSec;
    const endSec = Math.min(durationSec, startSec + bucketSec);
    let bucket = buckets.get(bucketIndex);
    if (!bucket) {
      bucket = { startSec, endSec, rawCount: 0, weightedScore: 0, matchedSignal: false };
      buckets.set(bucketIndex, bucket);
    }
    bucket.rawCount += itemCount;
    bucket.weightedScore += itemCount * effectiveWeight;
    if (signalWeight > 1) {
      bucket.matchedSignal = true;
    }
    totalRawCount += itemCount;
  }

  if (totalRawCount < minTotalDanmaku) {
    return buildStoryboardFallback(durationSec, count, "insufficient_danmaku", totalRawCount, bucketSec);
  }
  if (buckets.size < minSignalBuckets) {
    return buildStoryboardFallback(durationSec, count, "insufficient_buckets", totalRawCount, bucketSec);
  }

  const maxTime = durationSec >= 1 ? durationSec - 0.1 : durationSec;
  const rankedBuckets = Array.from(buckets.values())
    .map((bucket) => {
      const mid = roundTenth(Math.max(0, Math.min(maxTime, (bucket.startSec + bucket.endSec) / 2)));
      return {
        ...bucket,
        timeSec: mid,
        weightedScore: roundThousandth(bucket.weightedScore)
      };
    })
    .sort((a, b) => {
      if (b.weightedScore !== a.weightedScore) return b.weightedScore - a.weightedScore;
      if (b.rawCount !== a.rawCount) return b.rawCount - a.rawCount;
      return a.startSec - b.startSec;
    });

  const picked: PeakTimestampItem[] = [];
  for (const candidate of rankedBuckets) {
    if (picked.length >= count) {
      break;
    }
    const tooClose = picked.some((existing) => Math.abs(candidate.timeSec - existing.timeSec) < minGapSec);
    if (tooClose) {
      continue;
    }
    picked.push({
      timeSec: candidate.timeSec,
      rank: picked.length + 1,
      rawCount: candidate.rawCount,
      weightedScore: candidate.weightedScore,
      matchedSignal: candidate.matchedSignal
    });
  }

  if (picked.length < Math.min(count, minSignalBuckets)) {
    return buildStoryboardFallback(durationSec, count, "insufficient_buckets", totalRawCount, bucketSec);
  }

  return {
    items: picked,
    timestamps: picked.map((entry) => entry.timeSec),
    usedFallback: false,
    totalRawCount,
    bucketSec
  };
}
