export type VideoFrameDetail = "low" | "high";

export const DEFAULT_VIDEO_FRAME_DETAIL: VideoFrameDetail = "low";

export type VideoFrameQualityWarning = "source_below_720p";

export const VIDEO_FRAME_LOW_MAX_EDGE = 960;
export const VIDEO_FRAME_LOW_JPEG_QUALITY = 0.72;
export const VIDEO_FRAME_HIGH_MAX_EDGE = 1920;
export const VIDEO_FRAME_HIGH_JPEG_QUALITY = 0.9;
export const VIDEO_FRAME_HIGH_DETAIL_MIN_SOURCE_HEIGHT = 720;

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
}

export interface VideoFrameProvenanceFrameLike {
  detail?: unknown;
  sourceResolution?: unknown;
  outputResolution?: unknown;
  qualityWarning?: unknown;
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
  const record = value as Record<string, unknown>;
  return (
    typeof record.width === "number" &&
    Number.isFinite(record.width) &&
    record.width > 0 &&
    typeof record.height === "number" &&
    Number.isFinite(record.height) &&
    record.height > 0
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
    ...(qualityWarning ? { qualityWarning } : {})
  };
}

export function formatVideoFrameToolProvenanceLine(provenance: VideoFrameProvenance): string {
  const payload = JSON.stringify(provenance);
  if (provenance.qualityWarning === "source_below_720p") {
    return `画面元数据：${payload}\n注意：当前视频源高度低于 720px（source_below_720p），画面源清晰度不足，请勿强行臆测模糊小字。`;
  }
  return `画面元数据：${payload}`;
}
