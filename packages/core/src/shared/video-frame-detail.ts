import type { ContactSheetLayoutKind, ContactSheetMode } from "./contact-sheet.js";

export type VideoFrameDetail = "low" | "high";

export const DEFAULT_VIDEO_FRAME_DETAIL: VideoFrameDetail = "low";

export type VideoFrameQualityWarning = "source_below_720p";

export const VIDEO_FRAME_LOW_MAX_EDGE = 960;
export const VIDEO_FRAME_LOW_JPEG_QUALITY = 0.72;
export const VIDEO_FRAME_HIGH_MAX_EDGE = 1920;
export const VIDEO_FRAME_HIGH_JPEG_QUALITY = 0.9;
export const VIDEO_FRAME_HIGH_DETAIL_MIN_SOURCE_HEIGHT = 720;
export const DEDUP_EPSILON_SEC = 0.25;

export interface HistoricalFrameRequestSpec {
  times: readonly number[];
  spanSeconds?: number;
  maxFrames?: number;
  detail?: VideoFrameDetail;
  sheetMode?: ContactSheetMode;
}

export interface ExpandedFrameTarget {
  anchorTime: number;
  targetTime: number;
}

export interface FrameTargetCandidate extends ExpandedFrameTarget {
  isCenter?: boolean;
}

export interface ExpandFrameTargetsResult {
  targets: ExpandedFrameTarget[];
  truncatedTargets: ExpandedFrameTarget[];
}

export interface VideoFrameResolution {
  width: number;
  height: number;
}

export interface VideoFrameEncodeProfile {
  detail: VideoFrameDetail;
  maxEdge: number;
  jpegQuality: number;
}

export interface VideoFrameProvenance {
  detail: VideoFrameDetail;
  sourceResolution?: VideoFrameResolution;
  outputResolution?: VideoFrameResolution;
  qualityWarning?: VideoFrameQualityWarning;
  contactSheet?: boolean;
  sheetMode?: ContactSheetMode;
  layoutKind?: ContactSheetLayoutKind;
  timestamps?: number[];
  usedFallback?: boolean;
}

export interface VideoFrameProvenanceFrameLike {
  detail?: unknown;
  sourceResolution?: unknown;
  outputResolution?: unknown;
  qualityWarning?: unknown;
  contactSheet?: unknown;
  sheetMode?: unknown;
  layoutKind?: unknown;
  timestamps?: unknown;
  usedFallback?: unknown;
}

export function isVideoFrameDetail(value: unknown): value is VideoFrameDetail {
  return value === "low" || value === "high";
}

export function normalizeVideoFrameDetail(value: unknown): VideoFrameDetail {
  return value === "high" ? "high" : DEFAULT_VIDEO_FRAME_DETAIL;
}

export function parseVideoFrameDetail(value: unknown): VideoFrameDetail {
  if (value === undefined) {
    return DEFAULT_VIDEO_FRAME_DETAIL;
  }
  if (isVideoFrameDetail(value)) {
    return value;
  }
  throw new Error('detail 必须是 "low" 或 "high"');
}

export function getVideoFrameEncodeProfile(detail?: VideoFrameDetail): VideoFrameEncodeProfile {
  const normalized = normalizeVideoFrameDetail(detail);
  if (normalized === "high") {
    return {
      detail: "high",
      maxEdge: VIDEO_FRAME_HIGH_MAX_EDGE,
      jpegQuality: VIDEO_FRAME_HIGH_JPEG_QUALITY
    };
  }
  return {
    detail: "low",
    maxEdge: VIDEO_FRAME_LOW_MAX_EDGE,
    jpegQuality: VIDEO_FRAME_LOW_JPEG_QUALITY
  };
}

export function isVideoFrameResolution(value: unknown): value is VideoFrameResolution {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return false;
  }
  return (
    "width" in value &&
    typeof value.width === "number" &&
    Number.isFinite(value.width) &&
    value.width > 0 &&
    "height" in value &&
    typeof value.height === "number" &&
    Number.isFinite(value.height) &&
    value.height > 0
  );
}

export function normalizeVideoFrameResolution(value: unknown): VideoFrameResolution | undefined {
  if (!isVideoFrameResolution(value)) {
    return undefined;
  }
  return {
    width: Math.max(1, Math.round(value.width)),
    height: Math.max(1, Math.round(value.height))
  };
}

export function isVideoFrameQualityWarning(value: unknown): value is VideoFrameQualityWarning {
  return value === "source_below_720p";
}

export function getVideoFrameQualityWarning(
  detail: VideoFrameDetail,
  sourceResolution?: VideoFrameResolution | null
): VideoFrameQualityWarning | undefined {
  if (
    detail === "high" &&
    isVideoFrameResolution(sourceResolution) &&
    sourceResolution.height < VIDEO_FRAME_HIGH_DETAIL_MIN_SOURCE_HEIGHT
  ) {
    return "source_below_720p";
  }
  return undefined;
}

export function buildVideoFrameProvenance(
  frames: readonly VideoFrameProvenanceFrameLike[],
  fallbackDetail?: VideoFrameDetail
): VideoFrameProvenance {
  let detail: VideoFrameDetail | undefined;
  let sourceResolution: VideoFrameResolution | undefined;
  let outputResolution: VideoFrameResolution | undefined;
  let hasLowSourceWarning = false;
  let hasAnySourceResolution = false;
  let hasExplicitWarningWithoutSource = false;
  let contactSheet: boolean | undefined;
  let sheetMode: ContactSheetMode | undefined;
  let layoutKind: ContactSheetLayoutKind | undefined;
  let timestamps: number[] | undefined;
  let usedFallback: boolean | undefined;

  for (const frame of frames) {
    if (!detail && isVideoFrameDetail(frame?.detail)) {
      detail = frame.detail;
    }
    const resolvedSource = normalizeVideoFrameResolution(frame?.sourceResolution);
    if (resolvedSource) {
      hasAnySourceResolution = true;
      if (!sourceResolution) {
        sourceResolution = resolvedSource;
      }
      if (resolvedSource.height < VIDEO_FRAME_HIGH_DETAIL_MIN_SOURCE_HEIGHT) {
        hasLowSourceWarning = true;
      }
    } else if (isVideoFrameQualityWarning(frame?.qualityWarning)) {
      hasExplicitWarningWithoutSource = true;
    }
    if (!outputResolution) {
      outputResolution = normalizeVideoFrameResolution(frame?.outputResolution);
    }
    if (frame?.contactSheet === true) {
      contactSheet = true;
    }
    if (
      !sheetMode &&
      (frame?.sheetMode === "storyboard" || frame?.sheetMode === "slides" || frame?.sheetMode === "peaks")
    ) {
      sheetMode = frame.sheetMode;
    }
    if (!layoutKind && (frame?.layoutKind === "grid" || frame?.layoutKind === "weighted(2+4)")) {
      layoutKind = frame.layoutKind;
    }
    if (!timestamps && Array.isArray(frame?.timestamps) && frame.timestamps.every((t) => typeof t === "number" && Number.isFinite(t))) {
      timestamps = frame.timestamps.slice();
    }
    if (usedFallback === undefined && typeof frame?.usedFallback === "boolean") {
      usedFallback = frame.usedFallback;
    }
  }

  const resolvedDetail = detail ?? normalizeVideoFrameDetail(fallbackDetail);
  const qualityWarning: VideoFrameQualityWarning | undefined =
    resolvedDetail === "high" &&
    (hasLowSourceWarning || (!hasAnySourceResolution && hasExplicitWarningWithoutSource))
      ? "source_below_720p"
      : undefined;

  return {
    detail: resolvedDetail,
    ...(sourceResolution ? { sourceResolution } : {}),
    ...(outputResolution ? { outputResolution } : {}),
    ...(qualityWarning ? { qualityWarning } : {}),
    ...(contactSheet ? { contactSheet } : {}),
    ...(sheetMode ? { sheetMode } : {}),
    ...(layoutKind ? { layoutKind } : {}),
    ...(timestamps ? { timestamps } : {}),
    ...(usedFallback !== undefined ? { usedFallback } : {})
  };
}

export function formatVideoFrameToolProvenanceLine(provenance: VideoFrameProvenance): string {
  const payload = JSON.stringify(provenance);
  if (provenance.qualityWarning === "source_below_720p") {
    return `画面元数据：${payload}\n注意：当前视频源高度低于 720px（source_below_720p），画面源清晰度不足，请勿强行臆测模糊小字。`;
  }
  return `画面元数据：${payload}`;
}

export function dedupeFrameTargets(items: readonly FrameTargetCandidate[]): ExpandedFrameTarget[] {
  const normalized = items.map((item) => ({
    anchorTime: item.anchorTime,
    targetTime: item.targetTime,
    isCenter: item.isCenter ?? Math.abs(item.targetTime - item.anchorTime) < 1e-9
  }));
  normalized.sort((a, b) => {
    if (a.targetTime !== b.targetTime) return a.targetTime - b.targetTime;
    if (a.isCenter !== b.isCenter) return a.isCenter ? -1 : 1;
    return a.anchorTime - b.anchorTime;
  });
  const deduped: Array<ExpandedFrameTarget & { isCenter: boolean }> = [];
  for (const item of normalized) {
    const last = deduped[deduped.length - 1];
    if (last && item.targetTime - last.targetTime < DEDUP_EPSILON_SEC) {
      if (!last.isCenter && item.isCenter) {
        deduped[deduped.length - 1] = item;
      }
      continue;
    }
    deduped.push(item);
  }
  return deduped.map(({ anchorTime, targetTime }) => ({ anchorTime, targetTime }));
}

export function expandAndDedupeFrameTargets(
  spec: HistoricalFrameRequestSpec,
  duration?: number
): ExpandFrameTargetsResult {
  if (!spec || !Array.isArray(spec.times) || spec.times.length === 0) {
    throw new Error("目标时间点列表不能为空");
  }
  const spanSeconds = spec.spanSeconds === undefined ? 0 : spec.spanSeconds;
  if (typeof spanSeconds !== "number" || !Number.isFinite(spanSeconds) || spanSeconds < 0) {
    throw new Error("邻域跨度必须是大于或等于 0 的有限秒数");
  }
  if (
    spec.maxFrames !== undefined &&
    (typeof spec.maxFrames !== "number" || !Number.isFinite(spec.maxFrames) || spec.maxFrames < 0)
  ) {
    throw new Error("最大帧数上限必须是大于或等于 0 的有限数字");
  }
  const hasDuration = typeof duration === "number" && Number.isFinite(duration) && duration > 0;
  const maxTime = hasDuration ? duration : Number.POSITIVE_INFINITY;
  const expanded: FrameTargetCandidate[] = [];
  for (const anchorTime of spec.times) {
    if (typeof anchorTime !== "number" || !Number.isFinite(anchorTime) || anchorTime < 0) {
      throw new Error("目标时间点必须是大于或等于 0 的有限秒数");
    }
    if (hasDuration && anchorTime > duration) {
      throw new Error(`目标时间点 ${anchorTime} 秒超出视频时长 ${duration.toFixed(1)} 秒`);
    }
    if (spanSeconds > 0) {
      const before = Math.min(maxTime, Math.max(0, anchorTime - spanSeconds));
      const after = Math.min(maxTime, Math.max(0, anchorTime + spanSeconds));
      expanded.push({ anchorTime, targetTime: before, isCenter: false });
      expanded.push({ anchorTime, targetTime: anchorTime, isCenter: true });
      expanded.push({ anchorTime, targetTime: after, isCenter: false });
    } else {
      expanded.push({ anchorTime, targetTime: anchorTime, isCenter: true });
    }
  }
  const deduped = dedupeFrameTargets(expanded);
  if (spec.maxFrames !== undefined) {
    const limit = Math.floor(spec.maxFrames);
    if (deduped.length > limit) {
      return {
        targets: deduped.slice(0, limit),
        truncatedTargets: deduped.slice(limit)
      };
    }
  }
  return { targets: deduped, truncatedTargets: [] };
}
