export type Brand<T, Name extends string> = T & { readonly __brand: Name };

export type Seconds = Brand<number, "Seconds">;
export type Milliseconds = Brand<number, "Milliseconds">;
export type VideoKey = Brand<string, "VideoKey">;
export type SourceKey = Brand<string, "SourceKey">;
export type TrackKey = Brand<string, "TrackKey">;
export type ConversationId = Brand<string, "ConversationId">;
export type ContextKey = Brand<string, "ContextKey">;
export type Bvid = Brand<string, "Bvid">;
export type BiliEpisodeKey = Brand<string, "BiliEpisodeKey">;
export type BiliStorageId = Bvid | BiliEpisodeKey;
export type Cid = Brand<string, "Cid">;
export type YoutubeVideoId = Brand<string, "YoutubeVideoId">;

const BVID_RE = /^BV[0-9A-Za-z]+$/;
const BILI_EPISODE_KEY_RE = /^(?:pgc|cheese)~[1-9]\d*$/;
const CID_RE = /^[1-9]\d*$/;
const YOUTUBE_VIDEO_ID_RE = /^[A-Za-z0-9_-]{11}$/;

function isNonEmptyTrimmedString(value: unknown): value is string {
  return typeof value === "string" && value.length > 0 && value.trim() === value;
}

export function isSeconds(value: unknown): value is Seconds {
  return typeof value === "number" && Number.isFinite(value);
}

export function isMilliseconds(value: unknown): value is Milliseconds {
  return typeof value === "number" && Number.isFinite(value);
}

export function parseSeconds(value: unknown): Seconds | null {
  return isSeconds(value) ? value : null;
}

export function parseMilliseconds(value: unknown): Milliseconds | null {
  return isMilliseconds(value) ? value : null;
}

export function secondsToMs(seconds: Seconds): Milliseconds {
  const ms = Math.round(seconds * 1000);
  if (!isMilliseconds(ms)) {
    throw new RangeError("seconds out of range");
  }
  return ms;
}

export function msToSeconds(milliseconds: Milliseconds): Seconds {
  const seconds = Math.round(milliseconds) / 1000;
  if (!isSeconds(seconds)) {
    throw new RangeError("milliseconds out of range");
  }
  return seconds;
}

export function isVideoKey(value: unknown): value is VideoKey {
  return isNonEmptyTrimmedString(value);
}

export function parseVideoKey(value: unknown): VideoKey | null {
  if (typeof value !== "string") {
    return null;
  }
  const trimmed = value.trim();
  return isVideoKey(trimmed) ? trimmed : null;
}

export function isSourceKey(value: unknown): value is SourceKey {
  return isNonEmptyTrimmedString(value);
}

export function parseSourceKey(value: unknown): SourceKey | null {
  if (typeof value !== "string") {
    return null;
  }
  const trimmed = value.trim();
  return isSourceKey(trimmed) ? trimmed : null;
}

export function isTrackKey(value: unknown): value is TrackKey {
  return isNonEmptyTrimmedString(value);
}

export function parseTrackKey(value: unknown): TrackKey | null {
  if (typeof value !== "string") {
    return null;
  }
  const trimmed = value.trim();
  return isTrackKey(trimmed) ? trimmed : null;
}

export function isConversationId(value: unknown): value is ConversationId {
  return isNonEmptyTrimmedString(value);
}

export function parseConversationId(value: unknown): ConversationId | null {
  if (typeof value !== "string") {
    return null;
  }
  const trimmed = value.trim();
  return isConversationId(trimmed) ? trimmed : null;
}

export function isContextKey(value: unknown): value is ContextKey {
  return isNonEmptyTrimmedString(value);
}

export function parseContextKey(value: unknown): ContextKey | null {
  if (typeof value !== "string") {
    return null;
  }
  const trimmed = value.trim();
  return isContextKey(trimmed) ? trimmed : null;
}

export function isBvid(value: unknown): value is Bvid {
  return typeof value === "string" && BVID_RE.test(value);
}

export function parseBvid(value: unknown): Bvid | null {
  if (typeof value !== "string") {
    return null;
  }
  const trimmed = value.trim();
  return isBvid(trimmed) ? trimmed : null;
}

export function isBiliEpisodeKey(value: unknown): value is BiliEpisodeKey {
  return typeof value === "string" && BILI_EPISODE_KEY_RE.test(value);
}

export function parseBiliEpisodeKey(value: unknown): BiliEpisodeKey | null {
  if (typeof value !== "string") {
    return null;
  }
  const trimmed = value.trim();
  return isBiliEpisodeKey(trimmed) ? trimmed : null;
}

export function isBiliStorageId(value: unknown): value is BiliStorageId {
  return isBvid(value) || isBiliEpisodeKey(value);
}

export function parseBiliStorageId(value: unknown): BiliStorageId | null {
  return parseBvid(value) ?? parseBiliEpisodeKey(value);
}

export function isCid(value: unknown): value is Cid {
  return typeof value === "string" && CID_RE.test(value);
}

export function parseCid(value: unknown): Cid | null {
  if (typeof value === "number") {
    if (!Number.isSafeInteger(value) || value <= 0) {
      return null;
    }
    const text = String(value);
    return isCid(text) ? text : null;
  }
  if (typeof value !== "string") {
    return null;
  }
  const trimmed = value.trim();
  return isCid(trimmed) ? trimmed : null;
}

export function isYoutubeVideoId(value: unknown): value is YoutubeVideoId {
  return typeof value === "string" && YOUTUBE_VIDEO_ID_RE.test(value);
}

export function parseYoutubeVideoId(value: unknown): YoutubeVideoId | null {
  if (typeof value !== "string") {
    return null;
  }
  const trimmed = value.trim();
  return isYoutubeVideoId(trimmed) ? trimmed : null;
}
