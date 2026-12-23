import { readSpeechReview, type SubtitleBodyItem } from "@biliscript/core/shared/video-dto";
import type { ReviewMode } from "@biliscript/core/subtitle/speech-review";
import type { SiteId } from "@biliscript/core/shared/site";
import type { ClipState } from "@biliscript/reader/state/page-state";
import { isRecord } from "@biliscript/core/shared/record";
import { classifyBiliMediaUrlPriority } from "@biliscript/core/bilibili/media-cdn";

export const OCR_PORT = "bili-picture-subtitles";

export function supportsLocalTrackSite(site: SiteId): boolean {
  return site === "bilibili";
}

export function supportsLocalTracks(clip: ClipState): boolean {
  return supportsLocalTrackSite(clip.site) && clip.contentKind === "ugc" && !clip.isPreview;
}

export function supportsLocalSubtitleStorage(clip: ClipState): boolean {
  return (clip.site === "bilibili" || clip.site === "youtube") && Boolean(clip.bvid && clip.cid);
}

export interface OcrRegion {
  x: number;
  y: number;
  width: number;
  height: number;
}

export type OcrTarget = "detect" | "choose" | { from: number; to: number };

export interface OcrStart {
  kind: "start";
  urls: string[];
  duration: number;
  target: OcrTarget;
}

export type SpeechStart = {
  kind: "speech";
  mode: ReviewMode;
  duration: number;
  lines: SubtitleBodyItem[];
  urls: string[];
};

function isLine(line: unknown): line is SubtitleBodyItem {
  return isRecord(line) && typeof line.content === "string" && Boolean(line.content.trim()) &&
    typeof line.from === "number" && typeof line.to === "number" && Number.isFinite(line.to) &&
    line.from >= 0 && line.to > line.from &&
    (line.ocrUncertain === undefined || typeof line.ocrUncertain === "boolean") &&
    (line.speechReview === undefined || Boolean(readSpeechReview(line.speechReview)));
}

export function isReviewLines(lines: unknown, duration: number): lines is SubtitleBodyItem[] {
  return Array.isArray(lines) && lines.length > 0 && lines.every((line, i) =>
    isLine(line) && !line.speechReview && line.from >= (lines[i - 1]?.to ?? 0) && line.to <= duration + 1.5);
}

export function isSpeechStart(value: unknown): value is SpeechStart {
  if (!isRecord(value) || value.kind !== "speech" || (value.mode !== "gaps" && value.mode !== "proofread") ||
    typeof value.duration !== "number" || !Number.isFinite(value.duration) || value.duration <= 0 ||
    !isReviewLines(value.lines, value.duration)) return false;
  return Array.isArray(value.urls) && value.urls.length > 0 && value.urls.every(isOcrUrl);
}

export interface OcrChoice {
  kind: "choose";
  from: number;
  to: number;
  images: string[];
  emptySelection: boolean;
}

export type OcrEvent =
  | { kind: "ready" | "missing" | "failed" | "miss" }
  | { kind: "progress"; seconds: number; duration: number }
  | { kind: "preview" | "done"; lines: SubtitleBodyItem[] }
  | OcrChoice;

export function isOcrUrl(value: unknown): value is string {
  if (typeof value !== "string" || !value.startsWith("https://") || classifyBiliMediaUrlPriority(value) > 2) return false;
  const url = new URL(value);
  return !url.username && !url.password && !url.port;
}

export function isStart(value: unknown): value is OcrStart {
  return isRecord(value) && value.kind === "start" &&
    Array.isArray(value.urls) && value.urls.length > 0 && value.urls.every(isOcrUrl) &&
    typeof value.duration === "number" && Number.isFinite(value.duration) && value.duration >= 0 &&
    (value.target === "detect" || value.target === "choose" ||
      (isRecord(value.target) && typeof value.target.from === "number" && typeof value.target.to === "number" &&
       value.target.from >= 0 && Number.isFinite(value.target.to) && value.target.from < value.target.to));
}

export function isRegion(value: unknown): value is OcrRegion {
  return isRecord(value) && typeof value.x === "number" && typeof value.y === "number" &&
    typeof value.width === "number" && typeof value.height === "number" &&
    value.x >= 0 && value.y >= 0 && value.width > 0 && value.height > 0 &&
    value.x + value.width <= 1 && value.y + value.height <= 1;
}

export function isOcrEvent(value: unknown): value is OcrEvent {
  if (!isRecord(value)) return false;
  switch (value.kind) {
    case "ready":
    case "missing":
    case "failed":
    case "miss": return true;
    case "progress": return typeof value.seconds === "number" && typeof value.duration === "number" && value.duration > 0;
    case "choose":
      return typeof value.from === "number" && typeof value.to === "number" && typeof value.emptySelection === "boolean" && Array.isArray(value.images) &&
        value.images.length > 0 && value.images.every(src => typeof src === "string" && src.startsWith("data:image/jpeg;base64,"));
    case "preview":
    case "done":
      return Array.isArray(value.lines) && value.lines.every(isLine);
    default: return false;
  }
}
