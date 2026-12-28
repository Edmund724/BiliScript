import { logInfo, logWarn } from "../shared/logging.js";
import { detectSiteFromUrl, normalizeSiteId, type SiteId } from "../shared/site.js";
import type { SubtitleTrack } from "../shared/video-dto.js";
import {
  fromLegacyVideoStoragePair,
  toLegacyVideoStoragePair,
  type VideoRef
} from "../shared/video-ref.js";
import {
  validateSubtitleByDuration,
  type DurationValidationResult
} from "./duration-validation.js";
import { buildSubtitleCandidates } from "./signature.js";
import { trackIdentity, type TrackIdentity } from "./source-key.js";
import {
  normalizeSubtitleTracks,
  pickPreferredSubtitle,
  resolveTrackTarget,
  type PreferredSubtitleContext,
  type SubtitleTrackCandidate
} from "./track-selection-core.js";

export type { SubtitleTrackCandidate };

export interface SubtitleDurationMismatchError extends Error {
  code: "SUBTITLE_DURATION_MISMATCH";
  details: DurationValidationResult;
}

export interface SubtitleBodyCacheKeyInput {
  site: SiteId;
  bvid: string;
  cid: string;
  identity: TrackIdentity;
}

export interface SubtitleBodyCacheAdapter<T = unknown> {
  getCacheKey(input: SubtitleBodyCacheKeyInput): string;
  load(cacheKey: string): Promise<T[] | null | undefined>;
  save(cacheKey: string, body: T[]): Promise<{ ok: boolean } | void>;
  clear(cacheKey: string): Promise<void>;
}

export interface SubtitleBodyLog {
  cacheHit: string;
  cacheMismatch: string;
}

export type SubtitleBodyExit<T = unknown> = (body: T[]) => unknown;

export interface SubtitleBodyHooks<T = unknown> {
  onBody?: SubtitleBodyExit<T>;
  log?: SubtitleBodyLog;
}

export const DEFAULT_SUBTITLE_BODY_LOG: SubtitleBodyLog = {
  cacheHit: "[BILISCRIPT] using cached subtitle",
  cacheMismatch: "[BILISCRIPT] cached subtitle duration mismatch, clearing cache"
};

export interface SubtitleBodyRequestCore<T = unknown> {
  videoRef?: VideoRef;
  site?: SiteId;
  bvid: string;
  cid: string;
  videoDuration: number;
  url: string;
  lang: string;
  subtitleId?: string;
  forceRefresh?: boolean;
  isPreview?: boolean;
  cache: SubtitleBodyCacheAdapter<T>;
  fetchBody: () => Promise<T[]>;
  checkActive?: () => void;
  onCacheSaveFailed?: () => void;
}

export function resolveSubtitleBodyTarget({
  videoRef,
  site,
  bvid,
  cid,
  url
}: {
  videoRef?: VideoRef;
  site?: SiteId;
  bvid: string;
  cid: string;
  url: string;
}): { site: SiteId; bvid: string; cid: string } {
  const parsedRef =
    videoRef ??
    fromLegacyVideoStoragePair({
      bvid,
      cid,
      ...(site !== undefined ? { site: normalizeSiteId(site) } : {})
    });
  if (parsedRef) {
    const pair = toLegacyVideoStoragePair(parsedRef);
    switch (parsedRef.site) {
      case "youtube":
        return { site: "youtube", bvid: pair.bvid, cid: pair.cid };
      case "bilibili":
        return { site: "bilibili", bvid: pair.bvid, cid: pair.cid };
      default: {
        const _exhaustive: never = parsedRef;
        return _exhaustive;
      }
    }
  }
  return {
    site: site !== undefined ? normalizeSiteId(site) : detectSiteFromUrl(url),
    bvid,
    cid
  };
}

export async function loadTrackBodyCore<T = unknown>(
  {
    videoRef,
    site,
    bvid,
    cid,
    videoDuration,
    url,
    lang,
    subtitleId = "",
    forceRefresh = false,
    isPreview = false,
    cache,
    fetchBody,
    checkActive,
    onCacheSaveFailed
  }: SubtitleBodyRequestCore<T>,
  { onBody, log = DEFAULT_SUBTITLE_BODY_LOG }: SubtitleBodyHooks<T> = {}
): Promise<T[]> {
  if (!url) {
    throw new Error("字幕 URL 为空。");
  }
  const target = resolveSubtitleBodyTarget({
    ...(videoRef !== undefined ? { videoRef } : {}),
    ...(site !== undefined ? { site } : {}),
    bvid,
    cid,
    url
  });
  const cacheKey = cache.getCacheKey({
    site: target.site,
    bvid: target.bvid,
    cid: target.cid,
    identity: trackIdentity(subtitleId, url, lang)
  });

  if (!forceRefresh) {
    const cachedBody = await cache.load(cacheKey);
    if (cachedBody && Array.isArray(cachedBody) && cachedBody.length > 0) {
      const cachedCheck = validateSubtitleByDuration(cachedBody, videoDuration);
      if (!cachedCheck.ok) {
        logWarn(log.cacheMismatch, { cacheKey, reason: cachedCheck.reason });
        await cache.clear(cacheKey);
      } else {
        logInfo(log.cacheHit, { cacheKey, itemCount: cachedBody.length });
        checkActive?.();
        await onBody?.(cachedBody);
        return cachedBody;
      }
    }
  }

  const body = await fetchBody();
  checkActive?.();
  if (!Array.isArray(body) || body.length === 0) {
    throw new Error("字幕文件为空。");
  }
  const durationCheck = validateSubtitleByDuration(body, videoDuration);
  if (!durationCheck.ok) {
    const mismatchError: SubtitleDurationMismatchError = Object.assign(
      new Error("字幕时长与当前视频不匹配。"),
      {
        code: "SUBTITLE_DURATION_MISMATCH" as const,
        details: durationCheck
      }
    );
    throw mismatchError;
  }

  if (!isPreview) {
    const saveResult = await cache.save(cacheKey, body);
    if (saveResult && saveResult.ok === false) {
      onCacheSaveFailed?.();
    }
  }

  await onBody?.(body);
  return body;
}

export interface PreferredNativeSubtitleRequestCore<
  TBody = unknown,
  TTrack extends SubtitleTrackCandidate = SubtitleTrack
> {
  videoRef?: VideoRef;
  site?: SiteId;
  tracks: TTrack[] | null | undefined;
  preferred?: PreferredSubtitleContext;
  bvid: string;
  cid: string;
  videoDuration: number;
  forceRefresh?: boolean;
  isPreview?: boolean;
  cache: SubtitleBodyCacheAdapter<TBody>;
  fetchBodyForUrl: (url: string, track: TTrack) => Promise<TBody[]>;
  checkActive?: () => void;
  onCacheSaveFailed?: () => void;
  onRetry?: (error: unknown) => void;
  log?: SubtitleBodyLog;
}

export interface LoadedNativeSubtitle<
  TBody = unknown,
  TTrack extends SubtitleTrackCandidate = SubtitleTrack
> {
  tracks: TTrack[];
  track: TTrack;
  body: TBody[];
}

export async function loadPreferredNativeSubtitleCore<
  TBody = unknown,
  TTrack extends SubtitleTrackCandidate = SubtitleTrack
>({
  videoRef,
  site,
  tracks,
  preferred,
  bvid,
  cid,
  videoDuration,
  forceRefresh = false,
  isPreview = false,
  cache,
  fetchBodyForUrl,
  checkActive,
  onCacheSaveFailed,
  onRetry,
  log
}: PreferredNativeSubtitleRequestCore<TBody, TTrack>): Promise<
  LoadedNativeSubtitle<TBody, TTrack> | null
> {
  const normalizedTracks = normalizeSubtitleTracks(tracks);
  if (normalizedTracks.length === 0) {
    return null;
  }
  const preferredTrack = pickPreferredSubtitle(normalizedTracks, preferred);
  const candidates = buildSubtitleCandidates(normalizedTracks, preferredTrack);
  if (candidates.length === 0) {
    return null;
  }

  let lastError: unknown = null;
  for (const track of candidates) {
    if (lastError) onRetry?.(lastError);
    try {
      const target = resolveTrackTarget(track);
      const trackSite = track.site ?? site;
      const body = await loadTrackBodyCore<TBody>(
        {
          ...(videoRef !== undefined ? { videoRef } : {}),
          ...(trackSite !== undefined ? { site: trackSite } : {}),
          bvid,
          cid,
          videoDuration,
          url: target.url,
          lang: target.lang,
          subtitleId: target.id,
          forceRefresh,
          ...(isPreview ? { isPreview: true } : {}),
          cache,
          fetchBody: () => fetchBodyForUrl(target.url, track),
          ...(checkActive !== undefined ? { checkActive } : {}),
          ...(onCacheSaveFailed !== undefined ? { onCacheSaveFailed } : {})
        },
        { ...(log !== undefined ? { log } : {}) }
      );
      return { tracks: normalizedTracks, track, body };
    } catch (error) {
      lastError = error;
      checkActive?.();
    }
  }

  throw lastError || new Error("这个视频暂时没有可用字幕。");
}
