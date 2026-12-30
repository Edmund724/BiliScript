export const DHASH_WIDTH = 9;
export const DHASH_HEIGHT = 8;
export const DHASH_GRAY_LENGTH = DHASH_WIDTH * DHASH_HEIGHT;
export const DHASH_HEX_LENGTH = 16;

export const DEFAULT_DHASH_MAX_DISTANCE = 6;
export const DEFAULT_DARK_FRAME_LUMA_THRESHOLD = 18;
export const DEFAULT_DARK_FRAME_STDDEV_THRESHOLD = 12;

export interface FrameVisualFingerprint {
  readonly dhash: string;
  readonly meanLuma: number;
  readonly lumaStdDev: number;
}

export interface FrameLumaStats {
  readonly meanLuma: number;
  readonly lumaStdDev: number;
}

export interface DarkFrameOptions {
  readonly darkLumaThreshold?: number;
  readonly darkStdDevThreshold?: number;
}

export interface FrameDedupeCandidate extends FrameVisualFingerprint {
  readonly timestampSec: number;
}

export interface FrameDedupeOptions extends DarkFrameOptions {
  readonly maxHammingDistance?: number;
  readonly keepFallbackWhenEmpty?: boolean;
}

export type FrameDropReason = "dark" | "duplicate";

export interface DroppedFrame<T extends FrameDedupeCandidate> {
  readonly item: T;
  readonly reason: FrameDropReason;
  readonly distance?: number;
  readonly matchedTimestampSec?: number;
}

export interface FrameDedupeResult<T extends FrameDedupeCandidate> {
  readonly kept: T[];
  readonly dropped: DroppedFrame<T>[];
  readonly usedFallback: boolean;
  readonly darkDroppedCount: number;
  readonly duplicateDroppedCount: number;
}

const DHASH_HEX_RE = /^[0-9a-f]{16}$/i;

function popcount32(value: number): number {
  let v = value >>> 0;
  v -= (v >>> 1) & 0x55555555;
  v = (v & 0x33333333) + ((v >>> 2) & 0x33333333);
  v = (v + (v >>> 4)) & 0x0f0f0f0f;
  return (Math.imul(v, 0x01010101) >>> 24) & 0xff;
}

function parseDHashHalves(hex: string): readonly [number, number] {
  const normalized = hex.trim();
  if (!DHASH_HEX_RE.test(normalized)) {
    throw new Error(`无效的 64 位 dHash 十六进制字符串: ${hex}`);
  }
  const hi = Number.parseInt(normalized.slice(0, 8), 16) >>> 0;
  const lo = Number.parseInt(normalized.slice(8, 16), 16) >>> 0;
  return [hi, lo];
}

function formatDHashHex(hi: number, lo: number): string {
  return (
    (hi >>> 0).toString(16).padStart(8, "0") +
    (lo >>> 0).toString(16).padStart(8, "0")
  );
}

export function dhashHexToBigInt(hex: string): bigint {
  const [hi, lo] = parseDHashHalves(hex);
  return (BigInt(hi) << 32n) | BigInt(lo);
}

export function downsampleRgbaToGray(
  rgba: Uint8Array | Uint8ClampedArray,
  width: number,
  height: number,
  outWidth = DHASH_WIDTH,
  outHeight = DHASH_HEIGHT
): Uint8Array {
  if (!Number.isInteger(width) || !Number.isInteger(height) || width <= 0 || height <= 0) {
    throw new Error("无效的源图像尺寸");
  }
  if (!Number.isInteger(outWidth) || !Number.isInteger(outHeight) || outWidth <= 0 || outHeight <= 0) {
    throw new Error("无效的目标灰度图尺寸");
  }
  const requiredLength = width * height * 4;
  if (rgba.length < requiredLength) {
    throw new Error(`RGBA 像素长度不足：期望至少 ${requiredLength}，实际 ${rgba.length}`);
  }

  const gray = new Uint8Array(outWidth * outHeight);
  for (let dy = 0; dy < outHeight; dy += 1) {
    const rawY0 = Math.floor((dy * height) / outHeight);
    const y0 = Math.min(height - 1, rawY0);
    const y1 = Math.max(y0 + 1, Math.min(height, Math.floor(((dy + 1) * height) / outHeight)));
    for (let dx = 0; dx < outWidth; dx += 1) {
      const rawX0 = Math.floor((dx * width) / outWidth);
      const x0 = Math.min(width - 1, rawX0);
      const x1 = Math.max(x0 + 1, Math.min(width, Math.floor(((dx + 1) * width) / outWidth)));

      let sumLuma = 0;
      let count = 0;
      for (let sy = y0; sy < y1; sy += 1) {
        const rowOffset = sy * width;
        for (let sx = x0; sx < x1; sx += 1) {
          const offset = (rowOffset + sx) * 4;
          const r = rgba[offset] ?? 0;
          const g = rgba[offset + 1] ?? 0;
          const b = rgba[offset + 2] ?? 0;
          sumLuma += 299 * r + 587 * g + 114 * b;
          count += 1;
        }
      }
      const denom = count * 1000;
      gray[dy * outWidth + dx] = Math.floor((sumLuma + Math.floor(denom / 2)) / denom);
    }
  }
  return gray;
}

export function computeDHashFromGray(gray: ArrayLike<number>): string {
  if (gray.length < DHASH_GRAY_LENGTH) {
    throw new Error(`灰度数组长度不足：期望至少 ${DHASH_GRAY_LENGTH}，实际 ${gray.length}`);
  }
  let hi = 0;
  let lo = 0;
  for (let y = 0; y < DHASH_HEIGHT; y += 1) {
    const rowOffset = y * DHASH_WIDTH;
    for (let x = 0; x < DHASH_HEIGHT; x += 1) {
      const left = gray[rowOffset + x] ?? 0;
      const right = gray[rowOffset + x + 1] ?? 0;
      if (left < right) {
        const bitIndex = y * DHASH_HEIGHT + x;
        if (bitIndex < 32) {
          hi = (hi | (1 << (31 - bitIndex))) >>> 0;
        } else {
          lo = (lo | (1 << (63 - bitIndex))) >>> 0;
        }
      }
    }
  }
  return formatDHashHex(hi, lo);
}

export function computeLumaStatsFromGray(gray: ArrayLike<number>): FrameLumaStats {
  const length = gray.length;
  if (length <= 0) {
    throw new Error("灰度数组不能为空");
  }
  let sum = 0;
  for (let i = 0; i < length; i += 1) {
    sum += gray[i] ?? 0;
  }
  const meanLuma = sum / length;
  let varianceSum = 0;
  for (let i = 0; i < length; i += 1) {
    const delta = (gray[i] ?? 0) - meanLuma;
    varianceSum += delta * delta;
  }
  const lumaStdDev = Math.sqrt(varianceSum / length);
  return {
    meanLuma: Math.round(meanLuma * 1000) / 1000,
    lumaStdDev: Math.round(lumaStdDev * 1000) / 1000
  };
}

export function computeFrameFingerprintFromGray(gray: ArrayLike<number>): FrameVisualFingerprint {
  if (gray.length !== DHASH_GRAY_LENGTH) {
    throw new Error(`指纹灰度数组长度必须为 ${DHASH_GRAY_LENGTH}，实际 ${gray.length}`);
  }
  const dhash = computeDHashFromGray(gray);
  const { meanLuma, lumaStdDev } = computeLumaStatsFromGray(gray);
  return { dhash, meanLuma, lumaStdDev };
}

export function computeDHashFromRgba(
  rgba: Uint8Array | Uint8ClampedArray,
  width: number,
  height: number
): string {
  return computeDHashFromGray(downsampleRgbaToGray(rgba, width, height, DHASH_WIDTH, DHASH_HEIGHT));
}

export function computeFrameFingerprintFromRgba(
  rgba: Uint8Array | Uint8ClampedArray,
  width: number,
  height: number
): FrameVisualFingerprint {
  return computeFrameFingerprintFromGray(
    downsampleRgbaToGray(rgba, width, height, DHASH_WIDTH, DHASH_HEIGHT)
  );
}

export function hammingDistance(a: string, b: string): number {
  const [aHi, aLo] = parseDHashHalves(a);
  const [bHi, bLo] = parseDHashHalves(b);
  return popcount32(aHi ^ bHi) + popcount32(aLo ^ bLo);
}

export function isDarkFrame(
  stats: FrameLumaStats,
  options: DarkFrameOptions = {}
): boolean {
  const lumaThreshold = options.darkLumaThreshold ?? DEFAULT_DARK_FRAME_LUMA_THRESHOLD;
  const stdDevThreshold = options.darkStdDevThreshold ?? DEFAULT_DARK_FRAME_STDDEV_THRESHOLD;
  return stats.meanLuma < lumaThreshold && stats.lumaStdDev < stdDevThreshold;
}

function compareFallbackPriority<T extends FrameDedupeCandidate>(a: T, b: T): number {
  if (a.lumaStdDev !== b.lumaStdDev) {
    return b.lumaStdDev - a.lumaStdDev;
  }
  if (a.meanLuma !== b.meanLuma) {
    return b.meanLuma - a.meanLuma;
  }
  return a.timestampSec - b.timestampSec;
}

export function filterDistinctFrames<T extends FrameDedupeCandidate>(
  candidates: readonly T[],
  options: FrameDedupeOptions = {}
): FrameDedupeResult<T> {
  if (candidates.length === 0) {
    return {
      kept: [],
      dropped: [],
      usedFallback: false,
      darkDroppedCount: 0,
      duplicateDroppedCount: 0
    };
  }

  const maxDistance = options.maxHammingDistance ?? DEFAULT_DHASH_MAX_DISTANCE;
  const keepFallbackWhenEmpty = options.keepFallbackWhenEmpty !== false;
  const ordered = candidates
    .map((item, index) => ({ item, index }))
    .sort((a, b) => {
      if (a.item.timestampSec !== b.item.timestampSec) {
        return a.item.timestampSec - b.item.timestampSec;
      }
      return a.index - b.index;
    })
    .map((entry) => entry.item);

  const lit: T[] = [];
  const dropped: DroppedFrame<T>[] = [];
  let darkDroppedCount = 0;
  let duplicateDroppedCount = 0;

  for (const item of ordered) {
    if (isDarkFrame(item, options)) {
      dropped.push({ item, reason: "dark" });
      darkDroppedCount += 1;
      continue;
    }
    lit.push(item);
  }

  let usedFallback = false;
  if (lit.length === 0 && keepFallbackWhenEmpty) {
    const best = ordered.slice().sort(compareFallbackPriority)[0];
    if (best) {
      const remainingDropped = dropped.filter((entry) => entry.item !== best);
      return {
        kept: [best],
        dropped: remainingDropped,
        usedFallback: true,
        darkDroppedCount: Math.max(0, darkDroppedCount - 1),
        duplicateDroppedCount: 0
      };
    }
  }

  const kept: T[] = [];
  for (const item of lit) {
    let matched: { item: T; distance: number } | null = null;
    for (const existing of kept) {
      const distance = hammingDistance(existing.dhash, item.dhash);
      if (distance <= maxDistance) {
        matched = { item: existing, distance };
        break;
      }
    }
    if (matched) {
      dropped.push({
        item,
        reason: "duplicate",
        distance: matched.distance,
        matchedTimestampSec: matched.item.timestampSec
      });
      duplicateDroppedCount += 1;
      continue;
    }
    kept.push(item);
  }

  if (kept.length === 0 && keepFallbackWhenEmpty) {
    const best = ordered.slice().sort(compareFallbackPriority)[0];
    if (best) {
      usedFallback = true;
      const bestIndex = dropped.findIndex((entry) => entry.item === best);
      if (bestIndex >= 0) {
        const removed = dropped[bestIndex];
        dropped.splice(bestIndex, 1);
        if (removed?.reason === "dark") {
          darkDroppedCount = Math.max(0, darkDroppedCount - 1);
        } else if (removed?.reason === "duplicate") {
          duplicateDroppedCount = Math.max(0, duplicateDroppedCount - 1);
        }
      }
      kept.push(best);
    }
  }

  return {
    kept,
    dropped,
    usedFallback,
    darkDroppedCount,
    duplicateDroppedCount
  };
}
