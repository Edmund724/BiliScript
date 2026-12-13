import type {
  YoutubeCaptionTrackSnapshot,
  YoutubeChapterSnapshot,
  YoutubePageSnapshot
} from "../shared/messaging-protocol.js";
import { sendRuntimeMessage } from "../shared/messaging.js";
import { extractYoutubeVideoId } from "@biliscript/reader/shared/site";
import {
  resolveYoutubeBroadcastPhase,
  type YoutubeBroadcastPhase
} from "./broadcast-phase.js";
import { sleep } from "@biliscript/core/shared/utils";
import type { Chapter, VideoTagsStatus } from "@biliscript/core/shared/video-dto";
import { normalizeChapters } from "@biliscript/core/subtitle/chapters";

export type {
  YoutubeCaptionTrackSnapshot,
  YoutubeChapterSnapshot,
  YoutubePageSnapshot
};

export interface YoutubeVideoMetaSnapshot {
  videoId: string;
  title: string;
  author: string;
  description: string;
  duration: number;
  publishDate: string;
  isLiveContent: boolean;
  isLiveNow: boolean;
  isLiveReplay: boolean;
  isUpcoming: boolean;
  broadcastPhase: YoutubeBroadcastPhase;
  isPrivate: boolean;
  isUnlisted: boolean;
  playabilityStatus: string;
  playabilityReason: string;
  chapters: Chapter[];
  captionTracks: YoutubeCaptionTrackSnapshot[];
  translationLanguages: string[];
  innertubeContext: Record<string, unknown> | null;
  innertubeApiKey: string;
  transcriptParams: string;
  modernTranscriptParams: string;
  commentsContinuation: string;
  commentsDisabled: boolean;
  observedTimedtextUrls: string[];
  tags: string[];
  tagsStatus: Extract<VideoTagsStatus, "unsupported">;
}

export type YoutubeMainWorldReader = (
  expectedVideoId?: string
) => Promise<YoutubePageSnapshot | null | undefined>;

export type YoutubeTimedtextPotCapturer = (options: {
  expectedVideoId?: string;
  languageCode?: string;
  kind?: string;
}) => Promise<string[]>;

export type YoutubeFetchResponse = Pick<Response, "ok" | "status" | "text" | "json">;

export type YoutubeSameOriginFetch = (
  input: string,
  init?: RequestInit
) => Promise<YoutubeFetchResponse>;

export interface ReadYoutubePageSnapshotOptions {
  expectedVideoId?: string;
  maxAttempts?: number;
  retryDelayMs?: number;
}

const DEFAULT_MAX_SNAPSHOT_ATTEMPTS = 8;
const DEFAULT_SNAPSHOT_RETRY_DELAY_MS = 250;
const TRANSIENT_SNAPSHOT_ERROR = "未读取到 YouTube 页面播放器快照";

let mainWorldReaderForTests: YoutubeMainWorldReader | null = null;
let sameOriginFetchForTests: YoutubeSameOriginFetch | null = null;
let potCapturerForTests: YoutubeTimedtextPotCapturer | null = null;
const potCaptureInFlight = new Map<string, Promise<string[]>>();

export function setYoutubeMainWorldReaderForTests(reader: YoutubeMainWorldReader | null): void {
  mainWorldReaderForTests = reader;
}

export function setYoutubeSameOriginFetchForTests(fetcher: YoutubeSameOriginFetch | null): void {
  sameOriginFetchForTests = fetcher;
}

export function setYoutubePotCapturerForTests(capturer: YoutubeTimedtextPotCapturer | null): void {
  potCapturerForTests = capturer;
  potCaptureInFlight.clear();
}

export async function captureYoutubeTimedtextPot(options: {
  expectedVideoId?: string;
  languageCode?: string;
  kind?: string;
} = {}): Promise<string[]> {
  const expectedVideoId = String(options.expectedVideoId || "").trim() || extractYoutubeVideoId();
  const languageCode = String(options.languageCode || "").trim();
  const kind = String(options.kind || "").trim();
  if (potCapturerForTests) {
    const urls = await potCapturerForTests({ expectedVideoId, languageCode, kind });
    return Array.isArray(urls) ? urls.filter((u): u is string => typeof u === "string" && u.trim().length > 0) : [];
  }
  const dedupeKey = expectedVideoId || "__active__";
  const existing = potCaptureInFlight.get(dedupeKey);
  if (existing) {
    return existing;
  }
  const task = (async () => {
    try {
      const resp = await sendRuntimeMessage({
        type: "youtube-capture-timedtext-pot",
        ...(expectedVideoId ? { expectedVideoId } : {}),
        ...(languageCode ? { languageCode } : {}),
        ...(kind ? { kind } : {})
      });
      if (!resp?.ok || !Array.isArray(resp.observedTimedtextUrls)) {
        return [];
      }
      return resp.observedTimedtextUrls.filter((u): u is string => typeof u === "string" && u.trim().length > 0);
    } catch {
      return [];
    } finally {
      potCaptureInFlight.delete(dedupeKey);
    }
  })();
  potCaptureInFlight.set(dedupeKey, task);
  return task;
}

export function getYoutubeSameOriginFetch(): YoutubeSameOriginFetch {
  return sameOriginFetchForTests ?? ((input, init) => fetch(input, init));
}

function normalizePublishDate(raw: unknown): string {
  const text = String(raw ?? "").trim();
  if (!text) {
    return "";
  }
  const isoDate = text.match(/^(\d{4}-\d{2}-\d{2})/);
  return isoDate?.[1] ?? text;
}

function normalizePlainObject(value: unknown): Record<string, unknown> | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return null;
  }
  return value as Record<string, unknown>;
}

function normalizeCaptionTrack(raw: unknown): YoutubeCaptionTrackSnapshot | null {
  const item = normalizePlainObject(raw);
  if (!item) {
    return null;
  }
  const baseUrl = typeof item.baseUrl === "string" ? item.baseUrl.trim() : "";
  const languageCode = typeof item.languageCode === "string" ? item.languageCode.trim() : "";
  if (!baseUrl && !languageCode) {
    return null;
  }
  const normalized: YoutubeCaptionTrackSnapshot = {
    baseUrl,
    languageCode,
    name: typeof item.name === "string" ? item.name.trim() : ""
  };
  if (typeof item.kind === "string" && item.kind.trim()) {
    normalized.kind = item.kind.trim();
  }
  if (typeof item.vssId === "string" && item.vssId.trim()) {
    normalized.vssId = item.vssId.trim();
  }
  if (typeof item.isTranslatable === "boolean") {
    normalized.isTranslatable = item.isTranslatable;
  }
  return normalized;
}

export function normalizeYoutubePageSnapshot(
  raw: YoutubePageSnapshot,
  expectedVideoId = ""
): YoutubeVideoMetaSnapshot {
  const videoId = String(raw.videoId || expectedVideoId || "").trim();
  const rawDuration = Number(raw.duration);
  const duration = Number.isFinite(rawDuration) && rawDuration > 0 ? rawDuration : 0;
  const isLiveContent = Boolean(raw.isLiveContent);
  const isLiveNow = Boolean(raw.isLiveNow);
  const playabilityStatus =
    typeof raw.playabilityStatus === "string" ? raw.playabilityStatus.trim() : "";
  const broadcastPhase = resolveYoutubeBroadcastPhase({
    isLiveContent,
    isLiveNow,
    ...(raw.isUpcoming !== undefined ? { isUpcoming: Boolean(raw.isUpcoming) } : {}),
    playabilityStatus,
    ...(typeof raw.liveBroadcastStartTimestamp === "string"
      ? { liveBroadcastStartTimestamp: raw.liveBroadcastStartTimestamp }
      : {}),
    ...(typeof raw.liveBroadcastEndTimestamp === "string"
      ? { liveBroadcastEndTimestamp: raw.liveBroadcastEndTimestamp }
      : {}),
    duration,
    ...(raw.hasVodStream !== undefined ? { hasVodStream: Boolean(raw.hasVodStream) } : {})
  });
  const captionTracks = (Array.isArray(raw.captionTracks) ? raw.captionTracks : [])
    .map(normalizeCaptionTrack)
    .filter((item): item is YoutubeCaptionTrackSnapshot => item !== null);
  const translationLanguages = Array.isArray(raw.translationLanguages)
    ? Array.from(
        new Set(
          raw.translationLanguages
            .map((code) => (typeof code === "string" ? code.trim() : ""))
            .filter(Boolean)
        )
      )
    : [];
  const rawChapters = Array.isArray(raw.chapters) ? raw.chapters : [];
  const chapters = normalizeChapters(
    rawChapters.map((ch) => ({
      title: ch?.title ?? "",
      from: ch?.from ?? 0,
      to: ch?.to ?? 0,
      source: "youtube-chapters"
    }))
  );
  const observedTimedtextUrls = Array.isArray(raw.observedTimedtextUrls)
    ? raw.observedTimedtextUrls.filter(
        (url): url is string => typeof url === "string" && url.trim().length > 0
      )
    : [];

  return {
    videoId,
    title: String(raw.title || "").trim(),
    author: String(raw.author || "").trim(),
    description: typeof raw.description === "string" ? raw.description : "",
    duration,
    publishDate: normalizePublishDate(raw.publishDate),
    isLiveContent,
    isLiveNow,
    isLiveReplay: broadcastPhase === "live-replay",
    isUpcoming: broadcastPhase === "upcoming",
    broadcastPhase,
    isPrivate: Boolean(raw.isPrivate),
    isUnlisted: Boolean(raw.isUnlisted),
    playabilityStatus,
    playabilityReason: typeof raw.playabilityReason === "string" ? raw.playabilityReason.trim() : "",
    chapters,
    captionTracks,
    translationLanguages,
    innertubeContext: normalizePlainObject(raw.innertubeContext),
    innertubeApiKey: String(raw.innertubeApiKey || "").trim(),
    transcriptParams: String(raw.transcriptParams || "").trim(),
    modernTranscriptParams: String(raw.modernTranscriptParams || "").trim(),
    commentsContinuation: String(raw.commentsContinuation || "").trim(),
    commentsDisabled: Boolean(raw.commentsDisabled),
    observedTimedtextUrls,
    tags: [],
    tagsStatus: "unsupported"
  };
}

async function readSnapshotOnce(expectedVideoId: string): Promise<YoutubePageSnapshot | null> {
  if (mainWorldReaderForTests) {
    return (await mainWorldReaderForTests(expectedVideoId || undefined)) ?? null;
  }
  const resp = await sendRuntimeMessage({ type: "youtube-page-snapshot" });
  if (!resp?.ok) {
    const errText = String(resp?.error || "").trim();
    if (errText && errText !== TRANSIENT_SNAPSHOT_ERROR) {
      throw new Error(errText);
    }
    return null;
  }
  return resp.snapshot ?? null;
}

function isYoutubeSnapshotHydrated(raw: YoutubePageSnapshot): boolean {
  const hasTracks = Array.isArray(raw.captionTracks) && raw.captionTracks.length > 0;
  const rawDuration = Number(raw.duration);
  const hasDuration = Number.isFinite(rawDuration) && rawDuration > 0;
  const hasTranscriptParams =
    (typeof raw.transcriptParams === "string" && raw.transcriptParams.trim().length > 0) ||
    (typeof raw.modernTranscriptParams === "string" && raw.modernTranscriptParams.trim().length > 0);
  const isKnownRestrictedBroadcast =
    Boolean(raw.isLiveNow) ||
    Boolean(raw.isUpcoming) ||
    String(raw.playabilityStatus || "").trim().toUpperCase() === "LIVE_STREAM_OFFLINE";
  return hasTracks || hasDuration || hasTranscriptParams || isKnownRestrictedBroadcast;
}

export async function readYoutubePageSnapshot(
  options: ReadYoutubePageSnapshotOptions = {}
): Promise<YoutubeVideoMetaSnapshot> {
  const expectedVideoId = String(options.expectedVideoId || "").trim() || extractYoutubeVideoId();
  const maxAttempts = Math.max(1, Math.floor(options.maxAttempts ?? DEFAULT_MAX_SNAPSHOT_ATTEMPTS));
  const retryDelayMs = Math.max(0, Number(options.retryDelayMs ?? DEFAULT_SNAPSHOT_RETRY_DELAY_MS));

  let lastMismatchId = "";
  for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
    const raw = await readSnapshotOnce(expectedVideoId);
    const snapshotVideoId = String(raw?.videoId || "").trim();
    const videoIdMatches = !expectedVideoId || (Boolean(snapshotVideoId) && snapshotVideoId === expectedVideoId);
    if (raw && videoIdMatches) {
      lastMismatchId = "";
      if (isYoutubeSnapshotHydrated(raw) || attempt + 1 >= maxAttempts) {
        return normalizeYoutubePageSnapshot(raw, expectedVideoId);
      }
    } else if (raw) {
      lastMismatchId = snapshotVideoId;
    }
    if (attempt + 1 < maxAttempts && retryDelayMs > 0) {
      await sleep(retryDelayMs);
    }
  }

  if (expectedVideoId && lastMismatchId !== "") {
    throw new Error(
      `YouTube 页面视频快照尚未切换到目标视频（期望 ${expectedVideoId}，实际 ${lastMismatchId}）。`
    );
  }
  throw new Error(TRANSIENT_SNAPSHOT_ERROR);
}
